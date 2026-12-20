#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Сервер «Блок-Угадай»: отдаёт статику Mini App и API общего рейтинга.

Секретный ключ Supabase и токен Telegram-бота читаются только здесь, из .env
(или переменных окружения), и никогда не попадают в файлы фронтенда.
"""

import hashlib
import hmac
import ipaddress
import json
import math
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
ENV_PATH = os.path.join(BASE_DIR, '.env')


def load_dotenv(path):
    """Простой загрузчик .env: KEY=VALUE, поддержка кавычек и комментариев."""
    if not os.path.isfile(path):
        return
    try:
        with open(path, 'r', encoding='utf-8-sig') as handle:
            lines = handle.readlines()
    except OSError as exc:
        print('[server] Не удалось прочитать .env: %s' % exc, file=sys.stderr)
        return
    for line in lines:
        line = line.strip()
        if not line or line.startswith('#') or '=' not in line:
            continue
        key, value = line.split('=', 1)
        key = key.strip()
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in '"\'':
            value = value[1:-1]
        if key and key not in os.environ:
            os.environ[key] = value


load_dotenv(ENV_PATH)

SUPABASE_URL = (os.environ.get('SUPABASE_URL') or '').strip().rstrip('/')
SUPABASE_KEY = (
    os.environ.get('SUPABASE_SECRET_KEY')
    or os.environ.get('SUPABASE_SERVICE_ROLE_KEY')
    or os.environ.get('SUPABASE_KEY')
    or ''
).strip()
TELEGRAM_BOT_TOKEN = (os.environ.get('TELEGRAM_BOT_TOKEN') or '').strip()
# Гостевые сохранения без initData: разрешаем только локально (loopback + Host = localhost/127.0.0.1).
ALLOW_GUEST_SAVE = (os.environ.get('ALLOW_GUEST_SAVE') or '').strip().lower() in (
    '1', 'true', 'yes', 'on', 'да'
)
HOST = (os.environ.get('HOST') or '127.0.0.1').strip()
try:
    PORT = int(os.environ.get('PORT') or '8123')
except ValueError:
    PORT = 8123

LEADERBOARD_LIMIT = 10
MAX_BODY_BYTES = 16 * 1024
REQUEST_TIMEOUT = 15
INIT_DATA_MAX_AGE = 24 * 60 * 60

# Отдаём только эти файлы: .env, server.py, .git и README наружу не попадают.
STATIC_FILES = {
    '/': ('index.html', 'text/html; charset=utf-8'),
    '/index.html': ('index.html', 'text/html; charset=utf-8'),
    '/style.css': ('style.css', 'text/css; charset=utf-8'),
    '/blocks.js': ('blocks.js', 'application/javascript; charset=utf-8'),
    '/game.js': ('game.js', 'application/javascript; charset=utf-8'),
}


class ApiError(Exception):
    """Ошибка API с HTTP-статусом и безопасным текстом для клиента."""

    def __init__(self, status, message):
        super().__init__(message)
        self.status = status
        self.message = message


# --------------------------------------------------------------------------
# Supabase (PostgREST) — только с сервера
# --------------------------------------------------------------------------

def sb_request(method, resource, query=None, body=None, prefer=None):
    """Запрос к Supabase REST API с секретным ключом (service_role)."""
    if not SUPABASE_URL or not SUPABASE_KEY:
        raise ApiError(503, 'Сервер рейтинга не настроен: нет доступа к базе.')

    url = SUPABASE_URL + '/rest/v1/' + resource.lstrip('/')
    if query:
        url += '?' + urllib.parse.urlencode(query, doseq=True)

    headers = {
        'apikey': SUPABASE_KEY,
        'Authorization': 'Bearer ' + SUPABASE_KEY,
        'Accept': 'application/json',
    }
    data = None
    if body is not None:
        data = json.dumps(body, ensure_ascii=False).encode('utf-8')
        headers['Content-Type'] = 'application/json; charset=utf-8'
    if prefer:
        headers['Prefer'] = prefer

    request = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(request, timeout=REQUEST_TIMEOUT) as response:
            raw = response.read().decode('utf-8', 'replace')
            return response.status, (json.loads(raw) if raw.strip() else None)
    except urllib.error.HTTPError as exc:
        detail = ''
        try:
            detail = exc.read().decode('utf-8', 'replace')[:800]
        except Exception:
            pass
        print(
            '[supabase] %s %s -> HTTP %s: %s' % (method, resource, exc.code, detail),
            file=sys.stderr,
        )
        raise ApiError(502, 'Сервис рейтинга временно недоступен. Попробуй позже.')
    except Exception as exc:
        print(
            '[supabase] %s %s -> %s: %s' % (method, resource, type(exc).__name__, exc),
            file=sys.stderr,
        )
        raise ApiError(502, 'Сервис рейтинга временно недоступен. Попробуй позже.')


def as_int(value, default=0):
    """Безопасно приводит значение из БД к целому числу."""
    try:
        if isinstance(value, bool):
            return default
        return int(value)
    except (TypeError, ValueError, OverflowError):
        return default


def public_entry(row):
    """Поля записи, которые можно отдать игроку (без telegram_id)."""
    if not isinstance(row, dict):
        row = {}
    return {
        'id': as_int(row.get('id')),
        'name': str(row.get('name') or 'Игрок'),
        'score': max(0, as_int(row.get('score'))),
        'solved': max(0, as_int(row.get('solved'))),
        'best_streak': max(0, as_int(row.get('best_streak'))),
        'updated_at': row.get('updated_at'),
    }


def fetch_leaderboard():
    """Топ-10 игроков из public.tap_scores."""
    _, rows = sb_request(
        'GET',
        'tap_scores',
        query={
            'select': 'id,name,score,solved,best_streak,updated_at',
            'order': 'score.desc,updated_at.asc,id.asc',
            'limit': str(LEADERBOARD_LIMIT),
        },
    )
    if not isinstance(rows, list):
        return []
    return [public_entry(row) for row in rows]


def save_score_to_db(telegram_id, name, score, solved, best_streak):
    """
    Сохраняет лучший результат игрока по telegram_id.

    1. Пытается вставить новую строку; при конфликте по telegram_id ничего не делает.
    2. Для существующей строки обновляет поля, только если новый счёт больше старого
       (условие score < новый счёт защищает от гонки двух одновременных запросов).
    3. Если счёт не улучшен — возвращает текущую лучшую запись.
    """
    row = {
        'telegram_id': telegram_id,
        'name': name,
        'score': score,
        'solved': solved,
        'best_streak': best_streak,
    }

    _, inserted = sb_request(
        'POST',
        'tap_scores',
        query={'on_conflict': 'telegram_id'},
        body=row,
        prefer='resolution=ignore-duplicates,return=representation',
    )
    if isinstance(inserted, list) and inserted:
        return True, inserted[0]

    _, updated = sb_request(
        'PATCH',
        'tap_scores',
        query={
            'telegram_id': 'eq.%d' % telegram_id,
            'score': 'lt.%d' % score,
        },
        body={
            'name': name,
            'score': score,
            'solved': solved,
            'best_streak': best_streak,
        },
        prefer='return=representation',
    )
    if isinstance(updated, list) and updated:
        return True, updated[0]

    _, rows = sb_request(
        'GET',
        'tap_scores',
        query={
            'telegram_id': 'eq.%d' % telegram_id,
            'select': 'id,name,score,solved,best_streak,updated_at',
            'limit': '1',
        },
    )
    if not isinstance(rows, list) or not rows:
        raise ApiError(502, 'Не удалось получить результат игрока. Попробуй ещё раз.')
    return False, rows[0]


# --------------------------------------------------------------------------
# Проверка Telegram initData
# --------------------------------------------------------------------------

def verify_telegram_init_data(init_data, bot_token):
    """Проверяет подпись initData ботом; возвращает объект user или None."""
    if not init_data or not bot_token:
        return None
    try:
        pairs = urllib.parse.parse_qsl(init_data, keep_blank_values=True)
    except ValueError:
        return None

    data = {}
    for key, value in pairs:
        if key in data:
            return None
        data[key] = value

    received_hash = data.pop('hash', '')
    if not re.fullmatch(r'[0-9a-fA-F]{64}', received_hash or ''):
        return None

    check_string = '\n'.join('%s=%s' % (key, data[key]) for key in sorted(data))
    secret_key = hmac.new(
        b'WebAppData', bot_token.encode('utf-8'), hashlib.sha256
    ).digest()
    calculated = hmac.new(
        secret_key, check_string.encode('utf-8'), hashlib.sha256
    ).hexdigest()
    if not hmac.compare_digest(calculated, received_hash.lower()):
        return None

    try:
        auth_date = int(data.get('auth_date', '0'))
    except (TypeError, ValueError):
        return None
    if auth_date <= 0 or abs(time.time() - auth_date) > INIT_DATA_MAX_AGE:
        return None

    try:
        user = json.loads(data.get('user', '{}'))
    except (TypeError, ValueError):
        return None
    if not isinstance(user, dict):
        return None
    user_id = as_int(user.get('id'), 0)
    if user_id <= 0:
        return None
    user['id'] = user_id
    return user


def parse_client_telegram_id(payload):
    """Достаёт telegram_id (или гостевой id) из тела запроса."""
    raw_id = payload.get('telegram_id')
    if isinstance(raw_id, bool):
        raise ApiError(400, 'Не указан идентификатор игрока.')
    try:
        telegram_id = int(raw_id)
    except (TypeError, ValueError, OverflowError):
        raise ApiError(400, 'Не указан идентификатор игрока.')
    if telegram_id <= 0 or telegram_id > 9_000_000_000_000_000:
        raise ApiError(400, 'Не указан идентификатор игрока.')
    return telegram_id


def resolve_player_id(payload, allow_guest_local=False):
    """
    Если задан TELEGRAM_BOT_TOKEN — берём id только из проверенного initData.
    Исключение для локальной разработки: без initData и с allow_guest_local
    (только запросы с localhost/127.0.0.1) принимаем гостевой id из браузера.
    Без токена (режим разработки) доверяем telegram_id из браузера всегда.
    """
    if TELEGRAM_BOT_TOKEN:
        init_data = str(payload.get('initData') or '')
        if init_data:
            user = verify_telegram_init_data(init_data, TELEGRAM_BOT_TOKEN)
            if not user:
                raise ApiError(
                    401,
                    'Не удалось проверить данные Telegram. Открой игру как Telegram Mini App и попробуй снова.',
                )
            return user['id']
        if allow_guest_local:
            return parse_client_telegram_id(payload)
        raise ApiError(
            401,
            'Не удалось проверить данные Telegram. Открой игру как Telegram Mini App и попробуй снова.',
        )

    return parse_client_telegram_id(payload)


def parse_int_field(value, minimum, maximum):
    """Проверяет целое поле результата в допустимых пределах."""
    if isinstance(value, bool) or not isinstance(value, (int, float, str)):
        raise ApiError(400, 'Некорректные данные результата.')
    if isinstance(value, float) and (not math.isfinite(value) or not value.is_integer()):
        raise ApiError(400, 'Некорректные данные результата.')
    try:
        number = int(value)
    except (TypeError, ValueError, OverflowError):
        raise ApiError(400, 'Некорректные данные результата.')
    if number < minimum or number > maximum:
        raise ApiError(400, 'Некорректные данные результата.')
    return number


def clean_name(raw):
    """Убирает управляющие символы, лишние пробелы и ограничивает длину 64."""
    text = re.sub(r'[\x00-\x1f\x7f]+', ' ', str(raw or ''))
    text = re.sub(r'\s+', ' ', text).strip()
    return text[:64]


def is_loopback_client(address):
    """Проверяет, что TCP-клиент пришёл с петлевого адреса (127.0.0.1 / ::1)."""
    try:
        ip = ipaddress.ip_address(str(address or '').strip())
    except ValueError:
        return False
    mapped = getattr(ip, 'ipv4_mapped', None)
    if mapped is not None:
        ip = mapped
    return ip.is_loopback


def is_loopback_host(host_header):
    """Проверяет, что заголовок Host указывает на localhost / 127.0.0.1 / ::1."""
    if not host_header:
        return False
    host = host_header.strip()
    if any(ch in host for ch in '@/\\') or any(ch.isspace() for ch in host):
        return False
    try:
        hostname = urllib.parse.urlsplit('//' + host).hostname or ''
    except ValueError:
        return False
    return hostname.lower().rstrip('.') in ('127.0.0.1', 'localhost', '::1')


# --------------------------------------------------------------------------
# HTTP-обработчик: статика + API
# --------------------------------------------------------------------------

class Handler(BaseHTTPRequestHandler):
    server_version = 'BlockGuess/1.0'

    def send_json(self, status, payload):
        data = json.dumps(payload, ensure_ascii=False).encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(data)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.end_headers()
        self.wfile.write(data)

    def send_api_error(self, status, message):
        self.send_json(status, {'ok': False, 'error': message})

    def guest_fallback_allowed(self):
        """
        Гостевой режим без Telegram initData разрешён только при:
        ALLOW_GUEST_SAVE=1, петлевом клиенте и Host = localhost/127.0.0.1/::1.
        Запросы через reverse-proxy (с X-Forwarded-*) и с публичным доменом отклоняются.
        """
        if not (ALLOW_GUEST_SAVE and TELEGRAM_BOT_TOKEN):
            return False
        client = self.client_address[0] if self.client_address else ''
        if not is_loopback_client(client):
            return False
        if not is_loopback_host(self.headers.get('Host', '')):
            return False
        proxy_headers = (
            'X-Forwarded-For',
            'X-Forwarded-Host',
            'X-Forwarded-Proto',
            'X-Real-IP',
            'Forwarded',
        )
        if any(self.headers.get(header) for header in proxy_headers):
            return False
        return True

    def serve_static(self, path):
        entry = STATIC_FILES.get(path)
        if not entry:
            self.send_api_error(404, 'Страница не найдена.')
            return
        filename, content_type = entry
        try:
            with open(os.path.join(BASE_DIR, filename), 'rb') as handle:
                data = handle.read()
        except OSError:
            self.send_api_error(404, 'Файл не найден.')
            return
        self.send_response(200)
        self.send_header('Content-Type', content_type)
        self.send_header('Content-Length', str(len(data)))
        self.send_header('Cache-Control', 'no-cache')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        path = urllib.parse.urlsplit(self.path).path
        if path == '/api/leaderboard':
            try:
                self.send_json(200, {'ok': True, 'leaderboard': fetch_leaderboard()})
            except ApiError as exc:
                self.send_api_error(exc.status, exc.message)
            return
        if path == '/api/health':
            self.send_json(200, {'ok': True})
            return
        if path.startswith('/api/'):
            self.send_api_error(404, 'Неизвестный метод API.')
            return
        self.serve_static(path)

    def do_POST(self):
        path = urllib.parse.urlsplit(self.path).path
        if path != '/api/score':
            self.send_api_error(404, 'Неизвестный метод API.')
            return

        try:
            try:
                length = int(self.headers.get('Content-Length') or '0')
            except ValueError:
                raise ApiError(400, 'Некорректный запрос.')
            if length <= 0:
                raise ApiError(400, 'Пустой запрос.')
            if length > MAX_BODY_BYTES:
                raise ApiError(413, 'Слишком большой запрос.')

            raw = self.rfile.read(length)
            try:
                payload = json.loads(raw.decode('utf-8'))
            except (UnicodeDecodeError, ValueError):
                raise ApiError(400, 'Некорректный JSON.')
            if not isinstance(payload, dict):
                raise ApiError(400, 'Некорректный формат данных.')

            name = clean_name(payload.get('name')) or 'Игрок'
            score = parse_int_field(payload.get('score'), 1, 1_000_000_000)
            solved = parse_int_field(payload.get('solved'), 1, 1_000_000)
            best_streak = parse_int_field(payload.get('best_streak'), 0, 1_000_000)
            if best_streak > solved:
                raise ApiError(400, 'Некорректные данные результата.')
            telegram_id = resolve_player_id(
                payload, allow_guest_local=self.guest_fallback_allowed()
            )

            improved, entry = save_score_to_db(
                telegram_id, name, score, solved, best_streak
            )

            try:
                leaderboard = fetch_leaderboard()
            except ApiError:
                # Результат уже сохранён — не превращаем успех в ошибку.
                leaderboard = None

            self.send_json(200, {
                'ok': True,
                'improved': improved,
                'entry': public_entry(entry),
                'leaderboard': leaderboard,
            })
        except ApiError as exc:
            self.send_api_error(exc.status, exc.message)
        except Exception as exc:
            print(
                '[server] POST /api/score: %s: %s' % (type(exc).__name__, exc),
                file=sys.stderr,
            )
            self.send_api_error(500, 'Внутренняя ошибка сервера.')


def main():
    if not SUPABASE_URL or not SUPABASE_KEY:
        print(
            'Внимание: SUPABASE_URL / SUPABASE_SECRET_KEY не заданы — API рейтинга не работает.',
            file=sys.stderr,
        )
    else:
        host = urllib.parse.urlsplit(SUPABASE_URL).netloc
        print('Supabase подключён: %s' % host)

    if TELEGRAM_BOT_TOKEN:
        print('Проверка Telegram initData: включена.')
        if ALLOW_GUEST_SAVE:
            print('Гостевые сохранения: только для localhost/127.0.0.1 (ALLOW_GUEST_SAVE=1).')
    else:
        print(
            'Проверка Telegram initData: ВЫКЛЮЧЕНА (добавь TELEGRAM_BOT_TOKEN в .env для защиты).'
        )

    print('Сервер запущен: http://%s:%d' % (HOST, PORT))
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print('\nОстановлено.')
    finally:
        server.server_close()


if __name__ == '__main__':
    main()
