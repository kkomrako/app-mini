/* =========================================================================
   БЛОК-УГАДАЙ — игровая логика, пиксель-текстуры и анимированный фон
   ========================================================================= */

(function () {
  'use strict';

  /* =======================================================================
     УТИЛИТЫ
     ======================================================================= */

  const $ = (sel) => document.querySelector(sel);

  function hashString(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function mulberry32(a) {
    return function () {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const rgbCache = new Map();
  function hexToRgb(hex) {
    if (rgbCache.has(hex)) return rgbCache.get(hex);
    let h = hex.replace('#', '');
    if (h.length === 3) h = h.split('').map((ch) => ch + ch).join('');
    const n = parseInt(h, 16);
    const out = { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
    rgbCache.set(hex, out);
    return out;
  }

  /** amt: -1..1 — отрицательное затемняет, положительное осветляет */
  function shade(hex, amt) {
    const c = hexToRgb(hex);
    const target = amt > 0 ? 255 : 0;
    const p = Math.min(1, Math.abs(amt));
    const r = Math.round(c.r + (target - c.r) * p);
    const g = Math.round(c.g + (target - c.g) * p);
    const b = Math.round(c.b + (target - c.b) * p);
    return `rgb(${r},${g},${b})`;
  }

  function rgba(hex, a) {
    const c = hexToRgb(hex);
    return `rgba(${c.r},${c.g},${c.b},${a})`;
  }

  function fmt(n) {
    return Number(n).toLocaleString('ru-RU');
  }

  function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  function cleanName(raw) {
    return String(raw == null ? '' : raw).replace(/\s+/g, ' ').trim().slice(0, 20);
  }

  function nameKey(name) {
    return cleanName(name).toLocaleLowerCase('ru-RU');
  }

  function normalize(str) {
    return String(str)
      .toLowerCase()
      .replace(/ё/g, 'е')
      .replace(/[^a-zа-я0-9]/g, '');
  }

  function levenshtein(a, b) {
    if (a === b) return 0;
    const m = a.length;
    const n = b.length;
    if (!m) return n;
    if (!n) return m;
    let prev = new Array(n + 1);
    let curr = new Array(n + 1);
    for (let j = 0; j <= n; j++) prev[j] = j;
    for (let i = 1; i <= m; i++) {
      curr[0] = i;
      const ca = a.charCodeAt(i - 1);
      for (let j = 1; j <= n; j++) {
        const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
        curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      }
      const tmp = prev;
      prev = curr;
      curr = tmp;
    }
    return prev[n];
  }

  function loadLS(key, fallback) {
    try {
      const v = localStorage.getItem(key);
      return v === null ? fallback : v;
    } catch (e) {
      return fallback;
    }
  }

  function saveLS(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch (e) {
      /* localStorage может быть недоступен */
    }
  }

  /* =======================================================================
     ПИКСЕЛЬ-ТЕКСТУРЫ БЛОКОВ (16×16, генерируются один раз)
     ======================================================================= */

  const textureCache = new Map();
  let mysteryTexture = null;

  function fillRect(g, color, x, y, w, h) {
    g.fillStyle = color;
    g.fillRect(x, y, w, h);
  }

  function noiseFill(g, rnd, base, amt) {
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++) {
        g.fillStyle = shade(base, (rnd() * 2 - 1) * amt);
        g.fillRect(x, y, 1, 1);
      }
    }
  }

  function speckles(g, rnd, color, count, maxSize) {
    const size = maxSize || 1;
    for (let i = 0; i < count; i++) {
      const x = (rnd() * 16) | 0;
      const y = (rnd() * 16) | 0;
      const w = 1 + ((rnd() * size) | 0);
      const h = 1 + ((rnd() * size) | 0);
      g.fillStyle = color;
      g.fillRect(x, y, w, h);
    }
  }

  function pixelGlyph(g, rows, x0, y0, color) {
    g.fillStyle = color;
    for (let y = 0; y < rows.length; y++) {
      const bits = rows[y];
      for (let x = 0; x < 3; x++) {
        if (bits & (4 >> x)) g.fillRect(x0 + x, y0 + y, 1, 1);
      }
    }
  }

  function facet(g, x, y, w, h, topColor, bodyColor, bottomColor) {
    for (let i = 0; i < h; i++) {
      const ww = Math.max(1, w - i);
      const offset = Math.floor((w - ww) / 2);
      g.fillStyle = i === 0 ? topColor : i === h - 1 ? bottomColor : bodyColor;
      g.fillRect(x + offset, y + i, ww, 1);
    }
  }

  function paintBlock(g, block) {
    const rnd = mulberry32(hashString(block.id));
    const c = block.colors;

    switch (block.style) {
      case 'stone': {
        noiseFill(g, rnd, c.base, 0.09);
        speckles(g, rnd, shade(c.base, -0.18), 24);
        speckles(g, rnd, shade(c.base, 0.16), 16);
        break;
      }

      case 'dirt': {
        noiseFill(g, rnd, c.base, 0.16);
        speckles(g, rnd, shade(c.base, -0.28), 26);
        speckles(g, rnd, shade(c.base, 0.16), 18);
        break;
      }

      case 'grass': {
        noiseFill(g, rnd, c.base, 0.16);
        for (let x = 0; x < 16; x++) {
          const depth = 3 + Math.floor(rnd() * 3);
          for (let y = 0; y < depth; y++) {
            g.fillStyle = shade(c.accent, (rnd() * 2 - 1) * 0.14 + (y === 0 ? 0.07 : 0));
            g.fillRect(x, y, 1, 1);
          }
          g.fillStyle = shade(c.accent, -0.24);
          g.fillRect(x, depth, 1, 1);
        }
        break;
      }

      case 'cobble': {
        noiseFill(g, rnd, c.base, 0.1);
        for (let i = 0; i < 14; i++) {
          const x = (rnd() * 14) | 0;
          const y = (rnd() * 14) | 0;
          const w = 2 + ((rnd() * 4) | 0);
          const h = 2 + ((rnd() * 3) | 0);
          fillRect(g, shade(c.base, 0.06 + rnd() * 0.14), x, y, w, h);
          fillRect(g, shade(c.base, -0.4), x, y + h, w, 1);
          fillRect(g, shade(c.base, -0.4), x + w, y, 1, h);
          fillRect(g, shade(c.base, 0.26), x, y, w, 1);
        }
        break;
      }

      case 'log': {
        for (let x = 0; x < 16; x++) {
          const s = Math.sin(x * 1.9) * 0.05 + (rnd() * 2 - 1) * 0.07;
          g.fillStyle = shade(c.base, s);
          g.fillRect(x, 0, 1, 16);
        }
        fillRect(g, shade(c.base, -0.4), 0, 0, 2, 16);
        fillRect(g, shade(c.base, -0.4), 14, 0, 2, 16);
        fillRect(g, shade(c.base, 0.22), 2, 0, 1, 16);
        fillRect(g, shade(c.base, 0.22), 13, 0, 1, 16);
        speckles(g, rnd, shade(c.base, -0.32), 16);
        speckles(g, rnd, shade(c.base, 0.2), 8);
        break;
      }

      case 'planks': {
        for (let row = 0; row < 4; row++) {
          const y0 = row * 4;
          const tint = row % 2 === 0 ? 0.05 : -0.02;
          for (let y = y0; y < y0 + 4; y++) {
            for (let x = 0; x < 16; x++) {
              g.fillStyle = shade(c.base, tint + (rnd() * 2 - 1) * 0.07);
              g.fillRect(x, y, 1, 1);
            }
          }
          fillRect(g, shade(c.base, -0.42), 0, y0 + 3, 16, 1);
          const seam = 2 + ((rnd() * 12) | 0);
          fillRect(g, shade(c.base, -0.42), seam, y0, 1, 3);
          fillRect(g, shade(c.base, 0.16), 1 + ((rnd() * 6) | 0), y0 + 1, 3 + ((rnd() * 5) | 0), 1);
        }
        break;
      }

      case 'sand': {
        noiseFill(g, rnd, c.base, 0.07);
        speckles(g, rnd, shade(c.base, -0.18), 18);
        speckles(g, rnd, shade(c.base, 0.14), 14);
        break;
      }

      case 'ore': {
        noiseFill(g, rnd, c.base, 0.09);
        speckles(g, rnd, shade(c.base, -0.12), 18);
        for (let i = 0; i < 5; i++) {
          const x = 1 + ((rnd() * 13) | 0);
          const y = 1 + ((rnd() * 13) | 0);
          fillRect(g, shade(c.accent, -0.55), x - 1, y - 1, 4, 4);
          fillRect(g, c.accent, x, y, 2, 2);
          fillRect(g, c.accent, x + 1, y - 1, 1, 1);
          fillRect(g, shade(c.accent, 0.45), x, y, 1, 1);
        }
        break;
      }

      case 'leaves': {
        noiseFill(g, rnd, c.base, 0.3);
        speckles(g, rnd, shade(c.base, -0.35), 30);
        speckles(g, rnd, shade(c.base, 0.24), 26);
        for (let i = 0; i < 9; i++) {
          g.clearRect((rnd() * 16) | 0, (rnd() * 16) | 0, 1, 1);
        }
        break;
      }

      case 'gravel': {
        noiseFill(g, rnd, c.base, 0.2);
        for (let i = 0; i < 34; i++) {
          const x = (rnd() * 15) | 0;
          const y = (rnd() * 15) | 0;
          const s = rnd() < 0.4 ? 2 : 1;
          fillRect(g, shade(c.base, rnd() < 0.5 ? -0.24 : 0.2), x, y, s, s);
        }
        break;
      }

      case 'cactus': {
        noiseFill(g, rnd, c.base, 0.08);
        for (let x = 1; x < 16; x += 4) {
          fillRect(g, shade(c.base, -0.26), x, 0, 1, 16);
          fillRect(g, shade(c.base, 0.2), x + 1, 0, 1, 16);
        }
        for (let i = 0; i < 14; i++) {
          fillRect(g, c.accent2, (rnd() * 16) | 0, (rnd() * 16) | 0, 1, 1);
        }
        fillRect(g, shade(c.base, -0.38), 0, 0, 1, 16);
        fillRect(g, shade(c.base, -0.38), 15, 0, 1, 16);
        break;
      }

      case 'bricks': {
        g.fillStyle = shade(c.base, -0.5);
        g.fillRect(0, 0, 16, 16);
        for (let row = 0; row < 4; row++) {
          const y = row * 4;
          const offset = row % 2 ? 4 : 0;
          for (let bx = -8; bx < 16; bx += 8) {
            for (let yy = 0; yy < 3; yy++) {
              for (let xx = 0; xx < 7; xx++) {
                g.fillStyle = shade(c.base, (rnd() * 2 - 1) * 0.08);
                g.fillRect(bx + offset + xx, y + yy, 1, 1);
              }
            }
          }
        }
        break;
      }

      case 'glass': {
        g.clearRect(0, 0, 16, 16);
        fillRect(g, 'rgba(198,234,255,0.20)', 0, 0, 16, 16);
        fillRect(g, 'rgba(255,255,255,0.55)', 0, 0, 16, 1);
        fillRect(g, 'rgba(255,255,255,0.4)', 0, 0, 1, 16);
        fillRect(g, 'rgba(118,178,214,0.55)', 0, 15, 16, 1);
        fillRect(g, 'rgba(118,178,214,0.55)', 15, 0, 1, 16);
        fillRect(g, 'rgba(255,255,255,0.3)', 2, 12, 1, 1);
        for (let i = 0; i < 6; i++) {
          fillRect(g, 'rgba(255,255,255,0.3)', 3 + i, 10 - i, 2, 1);
        }
        break;
      }

      case 'tnt': {
        noiseFill(g, rnd, c.base, 0.12);
        fillRect(g, shade(c.base, -0.45), 0, 0, 16, 2);
        fillRect(g, shade(c.base, -0.45), 0, 14, 16, 2);
        fillRect(g, c.accent, 0, 5, 16, 6);
        fillRect(g, shade(c.accent, -0.16), 0, 10, 16, 1);
        pixelGlyph(g, [7, 2, 2, 2, 2], 2, 6, '#2a1a16');
        pixelGlyph(g, [5, 7, 5, 5, 5], 7, 6, '#2a1a16');
        pixelGlyph(g, [7, 2, 2, 2, 2], 12, 6, '#2a1a16');
        break;
      }

      case 'pumpkin': {
        noiseFill(g, rnd, c.base, 0.09);
        for (let x = 2; x < 16; x += 4) fillRect(g, shade(c.base, -0.24), x, 0, 1, 16);
        for (let x = 4; x < 16; x += 4) fillRect(g, shade(c.base, 0.14), x, 0, 1, 16);
        fillRect(g, shade(c.base, -0.4), 0, 15, 16, 1);
        fillRect(g, '#5f7a2a', 6, 0, 4, 2);
        fillRect(g, '#42571d', 6, 1, 4, 1);
        break;
      }

      case 'bookshelf': {
        noiseFill(g, rnd, c.base, 0.07);
        fillRect(g, shade(c.base, -0.45), 0, 0, 16, 3);
        fillRect(g, shade(c.base, -0.45), 0, 13, 16, 3);
        fillRect(g, shade(c.base, 0.14), 0, 0, 16, 1);
        fillRect(g, shade(c.base, 0.14), 0, 13, 16, 1);
        const bookColors = ['#8f3b3b', '#3b5a8f', '#3b8f5a', '#8f7a3b', '#7a3b8f', '#b06a3a', '#3b8f8a'];
        for (let shelf = 0; shelf < 2; shelf++) {
          const y0 = 4 + shelf * 5;
          let x = 1;
          while (x < 15) {
            const w = 1 + ((rnd() * 2) | 0);
            fillRect(g, bookColors[(rnd() * bookColors.length) | 0], x, y0, w, 4);
            fillRect(g, 'rgba(0,0,0,0.3)', x, y0 + 3, w, 1);
            x += w + 1;
          }
        }
        fillRect(g, shade(c.base, -0.42), 0, 9, 16, 1);
        break;
      }

      case 'snow': {
        noiseFill(g, rnd, c.base, 0.05);
        speckles(g, rnd, '#ffffff', 20);
        fillRect(g, rgba(c.accent, 0.45), 0, 14, 16, 2);
        break;
      }

      case 'ice': {
        noiseFill(g, rnd, c.base, 0.1);
        for (let i = 0; i < 5; i++) {
          let x = (rnd() * 16) | 0;
          let y = (rnd() * 16) | 0;
          for (let s = 0; s < 7; s++) {
            fillRect(g, 'rgba(255,255,255,0.45)', x, y, 1, 1);
            x++;
            y--;
            if (y < 0 || x > 15) break;
          }
        }
        fillRect(g, 'rgba(255,255,255,0.25)', 0, 0, 16, 1);
        break;
      }

      case 'clay': {
        noiseFill(g, rnd, c.base, 0.1);
        for (let i = 0; i < 9; i++) {
          const x = (rnd() * 14) | 0;
          const y = (rnd() * 14) | 0;
          fillRect(g, shade(c.base, -0.16), x, y, 2 + ((rnd() * 2) | 0), 2);
        }
        speckles(g, rnd, shade(c.base, 0.1), 16);
        break;
      }

      case 'lava': {
        noiseFill(g, rnd, c.base, 0.22);
        for (let i = 0; i < 14; i++) {
          const x = (rnd() * 14) | 0;
          const y = (rnd() * 15) | 0;
          fillRect(g, c.accent, x, y, 2, 1);
          fillRect(g, c.accent, x + 1, y + 1, 2, 1);
          fillRect(g, c.accent2, x, y, 1, 1);
        }
        break;
      }

      case 'netherrack': {
        noiseFill(g, rnd, c.base, 0.17);
        for (let i = 0; i < 10; i++) {
          const x = (rnd() * 12) | 0;
          const y = (rnd() * 16) | 0;
          fillRect(g, shade(c.base, -0.28), x, y, 2 + ((rnd() * 5) | 0), 1);
        }
        speckles(g, rnd, c.accent2, 18);
        break;
      }

      case 'glowstone': {
        noiseFill(g, rnd, c.base, 0.16);
        for (let i = 0; i < 15; i++) {
          const x = (rnd() * 14) | 0;
          const y = (rnd() * 14) | 0;
          fillRect(g, c.accent, x, y, 2, 2);
          fillRect(g, c.accent2, x, y, 1, 1);
          fillRect(g, shade(c.accent, -0.4), x, y + 2, 2, 1);
        }
        break;
      }

      case 'crafting': {
        noiseFill(g, rnd, c.base, 0.06);
        fillRect(g, shade(c.base, -0.5), 0, 0, 16, 1);
        fillRect(g, shade(c.base, -0.5), 0, 15, 16, 1);
        fillRect(g, shade(c.base, -0.5), 0, 0, 1, 16);
        fillRect(g, shade(c.base, -0.5), 15, 0, 1, 16);
        for (let i = 5; i < 16; i += 5) {
          fillRect(g, shade(c.base, -0.55), i, 1, 1, 14);
          fillRect(g, shade(c.base, -0.55), 1, i, 14, 1);
        }
        fillRect(g, shade(c.base, 0.25), 1, 1, 14, 1);
        break;
      }

      case 'furnace': {
        noiseFill(g, rnd, c.base, 0.09);
        fillRect(g, shade(c.base, -0.5), 0, 0, 16, 2);
        fillRect(g, shade(c.base, 0.22), 0, 0, 16, 1);
        fillRect(g, '#14161a', 3, 8, 10, 6);
        fillRect(g, '#30343a', 3, 8, 10, 1);
        fillRect(g, '#ff8a1e', 5, 12, 6, 2);
        fillRect(g, '#ffd35a', 6, 13, 2, 1);
        fillRect(g, '#ffd35a', 9, 13, 1, 1);
        fillRect(g, shade(c.base, -0.3), 2, 3, 1, 3);
        fillRect(g, shade(c.base, -0.3), 13, 4, 1, 2);
        break;
      }

      case 'chest': {
        noiseFill(g, rnd, c.base, 0.08);
        fillRect(g, '#33210f', 0, 0, 16, 1);
        fillRect(g, '#33210f', 0, 15, 16, 1);
        fillRect(g, '#33210f', 0, 0, 1, 16);
        fillRect(g, '#33210f', 15, 0, 1, 16);
        fillRect(g, shade(c.base, 0.22), 1, 1, 14, 1);
        fillRect(g, shade(c.base, 0.16), 1, 1, 1, 14);
        fillRect(g, shade(c.base, -0.4), 1, 14, 14, 1);
        fillRect(g, shade(c.base, -0.4), 14, 1, 1, 14);
        fillRect(g, '#3c2814', 1, 6, 14, 1);
        fillRect(g, '#d6cdb5', 7, 6, 2, 4);
        fillRect(g, '#8a8170', 7, 9, 2, 1);
        break;
      }

      case 'wool': {
        noiseFill(g, rnd, c.base, 0.06);
        for (let i = 0; i < 26; i++) {
          const x = (rnd() * 14) | 0;
          const y = (rnd() * 15) | 0;
          fillRect(g, shade(c.base, -0.09), x, y, 2, 1);
        }
        fillRect(g, rgba(c.accent, 0.4), 0, 15, 16, 1);
        break;
      }

      case 'melon': {
        noiseFill(g, rnd, c.base, 0.1);
        for (let x = 1; x < 16; x += 4) fillRect(g, shade(c.base, -0.3), x, 0, 1, 16);
        for (let i = 0; i < 16; i++) {
          fillRect(g, c.accent2, (rnd() * 16) | 0, (rnd() * 16) | 0, 1, 1);
        }
        break;
      }

      case 'shroomlight': {
        noiseFill(g, rnd, c.base, 0.16);
        for (let i = 0; i < 14; i++) {
          const x = (rnd() * 14) | 0;
          const y = (rnd() * 14) | 0;
          fillRect(g, c.accent, x, y, 2, 2);
          fillRect(g, c.accent2, x, y, 1, 1);
        }
        speckles(g, rnd, shade(c.base, -0.3), 12);
        break;
      }

      case 'honey': {
        noiseFill(g, rnd, c.base, 0.07);
        for (let i = 0; i < 7; i++) {
          const x = (rnd() * 12) | 0;
          const y = (rnd() * 12) | 0;
          fillRect(g, rgba('#ffffff', 0.16), x, y, 3, 3);
          fillRect(g, rgba('#ffffff', 0.25), x, y, 1, 1);
        }
        fillRect(g, shade(c.base, -0.3), 0, 15, 16, 1);
        break;
      }

      case 'obsidian': {
        noiseFill(g, rnd, c.base, 0.2);
        speckles(g, rnd, c.accent, 22);
        speckles(g, rnd, '#6f52a8', 10);
        fillRect(g, rgba('#b48cff', 0.25), 3, 2, 1, 2);
        break;
      }

      case 'bedrock': {
        noiseFill(g, rnd, c.base, 0.12);
        for (let i = 0; i < 16; i++) {
          const x = (rnd() * 14) | 0;
          const y = (rnd() * 14) | 0;
          fillRect(g, shade(c.base, rnd() < 0.55 ? -0.35 : 0.35), x, y, 2, 2);
        }
        break;
      }

      case 'quartz': {
        noiseFill(g, rnd, c.base, 0.035);
        fillRect(g, shade(c.base, -0.1), 0, 3, 16, 1);
        fillRect(g, shade(c.base, -0.1), 0, 9, 16, 1);
        fillRect(g, shade(c.base, -0.06), 0, 14, 16, 1);
        fillRect(g, '#ffffff', 0, 0, 16, 1);
        fillRect(g, '#ffffff', 0, 0, 1, 16);
        fillRect(g, shade(c.base, -0.22), 0, 15, 16, 1);
        fillRect(g, shade(c.base, -0.22), 15, 0, 1, 16);
        break;
      }

      case 'prismarine': {
        noiseFill(g, rnd, c.base, 0.08);
        for (let y = 0; y < 16; y += 5) {
          fillRect(g, shade(c.base, -0.22), 0, y, 16, 1);
          for (let x = 0; x < 16; x += 7) {
            const off = (y / 5) % 2 ? 3 : 0;
            fillRect(g, shade(c.base, -0.22), (x + off) % 16, y, 1, 5);
          }
        }
        speckles(g, rnd, c.accent2, 20);
        break;
      }

      case 'sealantern': {
        fillRect(g, '#266b60', 0, 0, 16, 16);
        fillRect(g, c.accent, 1, 1, 14, 14);
        fillRect(g, c.base, 3, 3, 10, 10);
        fillRect(g, '#ffffff', 5, 5, 6, 6);
        fillRect(g, c.accent, 6, 6, 4, 4);
        fillRect(g, '#ffffff', 7, 7, 2, 2);
        fillRect(g, rgba('#ffffff', 0.38), 2, 2, 2, 2);
        fillRect(g, rgba('#ffffff', 0.38), 12, 2, 2, 2);
        fillRect(g, rgba('#ffffff', 0.38), 2, 12, 2, 2);
        fillRect(g, rgba('#ffffff', 0.38), 12, 12, 2, 2);
        break;
      }

      case 'endstone': {
        noiseFill(g, rnd, c.base, 0.05);
        speckles(g, rnd, shade(c.base, -0.16), 24);
        speckles(g, rnd, '#f8f6cf', 12);
        break;
      }

      case 'purpur': {
        noiseFill(g, rnd, c.base, 0.08);
        speckles(g, rnd, shade(c.base, -0.22), 22);
        speckles(g, rnd, shade(c.base, 0.16), 12);
        fillRect(g, shade(c.base, 0.2), 0, 0, 16, 1);
        break;
      }

      case 'debris': {
        noiseFill(g, rnd, c.base, 0.16);
        for (let i = 0; i < 12; i++) {
          const x = (rnd() * 14) | 0;
          const y = (rnd() * 14) | 0;
          fillRect(g, c.accent, x, y, 1 + ((rnd() * 2) | 0), 1 + ((rnd() * 2) | 0));
        }
        speckles(g, rnd, c.accent2, 12);
        break;
      }

      case 'cryingobsidian': {
        noiseFill(g, rnd, c.base, 0.18);
        for (let i = 0; i < 6; i++) {
          const x = 2 + ((rnd() * 12) | 0);
          const y = (rnd() * 12) | 0;
          fillRect(g, c.accent, x, y, 1, 2 + ((rnd() * 2) | 0));
          fillRect(g, rgba('#c9a8ff', 0.7), x, y, 1, 1);
        }
        speckles(g, rnd, '#4c2f7a', 12);
        break;
      }

      case 'magma': {
        noiseFill(g, rnd, c.base, 0.18);
        for (let i = 0; i < 8; i++) {
          let x = (rnd() * 16) | 0;
          let y = (rnd() * 16) | 0;
          for (let s = 0; s < 5; s++) {
            fillRect(g, c.accent, x, y, 1, 1);
            if (rnd() < 0.35) fillRect(g, c.accent2, x, y, 1, 1);
            x += rnd() < 0.5 ? 1 : 0;
            y += rnd() < 0.7 ? 1 : -1;
            if (x > 15 || y > 15 || y < 0) break;
          }
        }
        break;
      }

      case 'amethyst': {
        noiseFill(g, rnd, c.base, 0.08);
        for (let i = 0; i < 6; i++) {
          const x = 1 + ((rnd() * 11) | 0);
          const y = 1 + ((rnd() * 11) | 0);
          facet(g, x, y, 3 + ((rnd() * 2) | 0), 3, c.accent, shade(c.base, 0.18), c.accent2);
        }
        speckles(g, rnd, '#e6d4ff', 6);
        break;
      }

      case 'gem': {
        noiseFill(g, rnd, c.base, 0.05);
        for (let i = 0; i < 6; i++) {
          const x = 1 + ((rnd() * 12) | 0);
          const y = 1 + ((rnd() * 12) | 0);
          facet(g, x, y, 2 + ((rnd() * 2) | 0), 2, c.accent, shade(c.base, 0.22), c.accent2);
        }
        fillRect(g, 'rgba(255,255,255,0.22)', 0, 0, 16, 1);
        fillRect(g, 'rgba(0,0,0,0.22)', 0, 15, 16, 1);
        fillRect(g, 'rgba(0,0,0,0.22)', 15, 0, 1, 16);
        break;
      }

      case 'netherite': {
        noiseFill(g, rnd, c.base, 0.12);
        for (let i = 0; i < 8; i++) {
          const x = (rnd() * 12) | 0;
          const y = (rnd() * 12) | 0;
          fillRect(g, c.accent, x, y, 1, 3);
        }
        fillRect(g, shade(c.base, 0.18), 0, 0, 16, 1);
        fillRect(g, shade(c.base, 0.1), 0, 0, 1, 16);
        fillRect(g, shade(c.base, -0.35), 0, 15, 16, 1);
        break;
      }

      case 'beacon': {
        noiseFill(g, rnd, '#1a232c', 0.1);
        fillRect(g, '#0d1319', 0, 0, 16, 2);
        fillRect(g, '#0d1319', 0, 14, 16, 2);
        fillRect(g, '#0d1319', 0, 0, 2, 16);
        fillRect(g, '#0d1319', 14, 0, 2, 16);
        fillRect(g, '#1f3a44', 3, 3, 10, 10);
        facet(g, 5, 5, 6, 5, '#b8fff7', c.accent, '#2f9e97');
        fillRect(g, '#ffffff', 7, 6, 2, 2);
        break;
      }

      case 'enchant': {
        noiseFill(g, rnd, c.base, 0.14);
        fillRect(g, '#7a2626', 4, 2, 8, 7);
        fillRect(g, '#d8cba8', 5, 3, 6, 5);
        fillRect(g, '#9b2f2f', 7, 2, 2, 7);
        fillRect(g, shade(c.base, 0.2), 0, 0, 16, 1);
        for (let i = 0; i < 9; i++) {
          fillRect(g, c.accent2, (rnd() * 16) | 0, (rnd() * 16) | 0, 1, 1);
        }
        fillRect(g, '#5a3a8a', 2, 11, 2, 1);
        fillRect(g, '#5a3a8a', 12, 10, 2, 1);
        break;
      }

      case 'spawner': {
        noiseFill(g, rnd, c.base, 0.12);
        fillRect(g, rgba(c.accent2, 0.16), 3, 3, 10, 10);
        fillRect(g, c.accent, 1, 1, 1, 14);
        fillRect(g, c.accent, 5, 1, 1, 14);
        fillRect(g, c.accent, 9, 1, 1, 14);
        fillRect(g, c.accent, 13, 1, 1, 14);
        fillRect(g, c.accent, 1, 1, 14, 1);
        fillRect(g, c.accent, 1, 5, 14, 1);
        fillRect(g, c.accent, 1, 9, 14, 1);
        fillRect(g, c.accent, 1, 13, 14, 1);
        fillRect(g, '#0e181c', 6, 6, 4, 4);
        fillRect(g, rgba(c.accent2, 0.6), 7, 7, 2, 2);
        break;
      }

      case 'dragonegg': {
        noiseFill(g, rnd, c.base, 0.14);
        for (let i = 0; i < 16; i++) {
          const x = (rnd() * 15) | 0;
          const y = (rnd() * 15) | 0;
          fillRect(g, c.accent, x, y, 1 + ((rnd() * 2) | 0), 1);
        }
        fillRect(g, 'rgba(255,255,255,0.16)', 2, 2, 3, 2);
        fillRect(g, 'rgba(0,0,0,0.3)', 0, 15, 16, 1);
        break;
      }

      case 'command': {
        noiseFill(g, rnd, c.base, 0.07);
        fillRect(g, c.accent2, 0, 0, 16, 1);
        fillRect(g, c.accent2, 0, 0, 1, 16);
        fillRect(g, c.accent, 0, 15, 16, 1);
        fillRect(g, c.accent, 15, 0, 1, 16);
        fillRect(g, shade(c.base, -0.16), 3, 3, 10, 10);
        for (let y = 4; y < 13; y += 3) {
          for (let x = 4; x < 13; x += 3) {
            fillRect(g, shade(c.base, -0.45), x, y, 1, 1);
          }
        }
        break;
      }

      case 'barrier': {
        g.clearRect(0, 0, 16, 16);
        fillRect(g, rgba(c.base, 0.2), 0, 0, 16, 16);
        for (let i = 0; i < 16; i++) {
          fillRect(g, rgba(c.base, 0.55), i, i, 1, 1);
          fillRect(g, rgba(c.base, 0.55), 15 - i, i, 1, 1);
        }
        fillRect(g, rgba(c.accent, 0.8), 0, 0, 16, 1);
        fillRect(g, rgba(c.accent, 0.8), 0, 15, 16, 1);
        fillRect(g, rgba(c.accent, 0.8), 0, 0, 1, 16);
        fillRect(g, rgba(c.accent, 0.8), 15, 0, 1, 16);
        break;
      }

      case 'structure': {
        noiseFill(g, rnd, c.base, 0.08);
        fillRect(g, c.accent2, 0, 0, 16, 1);
        fillRect(g, c.accent2, 0, 15, 16, 1);
        fillRect(g, c.accent2, 0, 0, 1, 16);
        fillRect(g, c.accent2, 15, 0, 1, 16);
        fillRect(g, rgba(c.accent2, 0.42), 5, 2, 1, 12);
        fillRect(g, rgba(c.accent2, 0.42), 10, 2, 1, 12);
        fillRect(g, rgba(c.accent2, 0.42), 2, 5, 12, 1);
        fillRect(g, rgba(c.accent2, 0.42), 2, 10, 12, 1);
        fillRect(g, c.accent2, 2, 2, 2, 2);
        fillRect(g, c.accent2, 12, 12, 2, 2);
        break;
      }

      default: {
        noiseFill(g, rnd, c.base, 0.1);
        speckles(g, rnd, shade(c.base, -0.2), 18);
      }
    }
  }

  function getTexture(block) {
    if (textureCache.has(block.id)) return textureCache.get(block.id);
    const canvas = document.createElement('canvas');
    canvas.width = 16;
    canvas.height = 16;
    const g = canvas.getContext('2d');
    g.imageSmoothingEnabled = false;
    paintBlock(g, block);
    textureCache.set(block.id, canvas);
    return canvas;
  }

  function getMysteryTexture() {
    if (mysteryTexture) return mysteryTexture;
    const canvas = document.createElement('canvas');
    canvas.width = 16;
    canvas.height = 16;
    const g = canvas.getContext('2d');
    g.imageSmoothingEnabled = false;
    const rnd = mulberry32(777);
    noiseFill(g, rnd, '#363c44', 0.12);
    speckles(g, rnd, '#2a2f36', 18);
    speckles(g, rnd, '#464d56', 12);
    // лёгкая рамка
    fillRect(g, 'rgba(0,0,0,0.45)', 0, 0, 16, 1);
    fillRect(g, 'rgba(0,0,0,0.45)', 0, 15, 16, 1);
    fillRect(g, 'rgba(0,0,0,0.45)', 0, 0, 1, 16);
    fillRect(g, 'rgba(0,0,0,0.45)', 15, 0, 1, 16);
    mysteryTexture = canvas;
    return canvas;
  }

  /* =======================================================================
     СОСТОЯНИЕ И DOM
     ======================================================================= */

  const state = {
    phase: 'intro', // intro | playing | reveal | over
    score: 0,
    best: 0,
    hearts: 3,
    streak: 0,
    bestStreak: 0,
    solved: 0,
    collection: new Set(),
    used: new Set(),
    round: null,
    muted: false,
    scores: [],
    playerName: '',
    scoreSaved: false,
    lastSavedKey: null,
    lastSavedId: null,
    cloudMode: false,
    cloudLoading: false,
    cloudError: '',
    savingScore: false,
    leaderboardReturnFocus: null
  };

  const MAX_HEARTS = 3;
  const HINT_PENALTY = 0.35;
  const SCORES_KEY = 'blockguess.scores.v1';
  const PLAYER_KEY = 'blockguess.playerName';
  const GUEST_ID_KEY = 'blockguess.guestId';
  const MAX_STORED_SCORES = 20;
  const MAX_SHOWN_SCORES = 10;
  const el = {};

  let displayScore = 0;
  let scoreRaf = null;
  let lastBlockId = null;

  function cacheElements() {
    el.bg = $('#bg');
    el.score = $('#score');
    el.best = $('#best');
    el.hearts = $('#hearts');
    el.soundBtn = $('#soundBtn');
    el.helpBtn = $('#helpBtn');
    el.brandIcon = $('#brandIcon');
    el.blockFrame = $('#blockFrame');
    el.preview = $('#preview');
    el.rarityBadge = $('#rarityBadge');
    el.streakBadge = $('#streakBadge');
    el.roundValue = $('#roundValue');
    el.hintCounter = $('#hintCounter');
    el.hints = $('#hints');
    el.playArea = $('#playArea');
    el.revealArea = $('#revealArea');
    el.answerForm = $('#answerForm');
    el.answerInput = $('#answerInput');
    el.message = $('#message');
    el.hintBtn = $('#hintBtn');
    el.hintCost = $('#hintCost');
    el.skipBtn = $('#skipBtn');
    el.revealTitle = $('#revealTitle');
    el.revealName = $('#revealName');
    el.revealRarity = $('#revealRarity');
    el.breakdown = $('#breakdown');
    el.nextBtn = $('#nextBtn');
    el.collection = $('#collection');
    el.collectionCount = $('#collectionCount');
    el.startIcon = $('#startIcon');
    el.startMeta = $('#startMeta');
    el.rulesDetails = $('#rulesDetails');
    el.introModal = $('#introModal');
    el.startBtn = $('#startBtn');
    el.introLeaderboardBtn = $('#introLeaderboardBtn');
    el.gameOverModal = $('#gameOverModal');
    el.overRank = $('#overRank');
    el.finalScore = $('#finalScore');
    el.finalSolved = $('#finalSolved');
    el.finalStreak = $('#finalStreak');
    el.finalBest = $('#finalBest');
    el.saveScoreForm = $('#saveScoreForm');
    el.playerName = $('#playerName');
    el.saveScoreBtn = $('#saveScoreBtn');
    el.saveScoreMsg = $('#saveScoreMsg');
    el.restartBtn = $('#restartBtn');
    el.overLeaderboardBtn = $('#overLeaderboardBtn');
    el.leaderboardModal = $('#leaderboardModal');
    el.lbSubtitle = $('#lbSubtitle');
    el.leaderboardBody = $('#leaderboardBody');
    el.closeLeaderboardBtn = $('#closeLeaderboardBtn');
  }

  /* =======================================================================
     ЗВУК (WebAudio, без файлов)
     ======================================================================= */

  let audioCtx = null;

  function sfx(type) {
    if (state.muted) return;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      if (!audioCtx) audioCtx = new Ctx();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      const now = audioCtx.currentTime;
      const play = (freq, dur, delay, wave, vol) => {
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = wave || 'square';
        osc.frequency.setValueAtTime(freq, now + delay);
        gain.gain.setValueAtTime(0.0001, now + delay);
        gain.gain.exponentialRampToValueAtTime(vol || 0.05, now + delay + 0.012);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + delay + dur);
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start(now + delay);
        osc.stop(now + delay + dur + 0.03);
      };
      switch (type) {
        case 'click':
          play(540, 0.06, 0, 'square', 0.035);
          break;
        case 'hint':
          play(640, 0.09, 0, 'triangle', 0.05);
          play(860, 0.08, 0.07, 'triangle', 0.04);
          break;
        case 'wrong':
          play(190, 0.16, 0, 'sawtooth', 0.045);
          play(120, 0.22, 0.12, 'sawtooth', 0.04);
          break;
        case 'correct': {
          [523, 659, 784, 1046].forEach((f, i) => play(f, 0.15, i * 0.065, 'square', 0.045));
          break;
        }
        case 'skip':
          play(320, 0.1, 0, 'triangle', 0.045);
          play(230, 0.16, 0.09, 'triangle', 0.045);
          break;
        case 'over': {
          [392, 330, 262, 196].forEach((f, i) => play(f, 0.22, i * 0.13, 'triangle', 0.05));
          break;
        }
      }
    } catch (e) {
      /* звук не критичен */
    }
  }

  /* =======================================================================
     ФОН: ПИКСЕЛЬНЫЙ ЗАКАТ
     ======================================================================= */

  function initBackground() {
    const canvas = el.bg;
    const g = canvas.getContext('2d');
    let W = 0;
    let H = 0;
    let sky = null;
    let groundTop = 0;
    let groundH = 0;
    let stars = [];
    let clouds = [];
    let flies = [];
    let farHill = [];
    let nearHill = [];
    let trees = [];
    let grassTiles = [];
    let groundDots = [];
    let moon = null;

    function build() {
      const rnd = mulberry32(20240613);
      const DPR = Math.min(window.devicePixelRatio || 1, 2);
      W = window.innerWidth;
      H = window.innerHeight;
      canvas.width = Math.max(1, Math.round(W * DPR));
      canvas.height = Math.max(1, Math.round(H * DPR));
      canvas.style.width = W + 'px';
      canvas.style.height = H + 'px';
      g.setTransform(DPR, 0, 0, DPR, 0, 0);
      g.imageSmoothingEnabled = false;

      sky = g.createLinearGradient(0, 0, 0, H);
      sky.addColorStop(0, '#05080f');
      sky.addColorStop(0.42, '#0b1524');
      sky.addColorStop(0.7, '#1b2a42');
      sky.addColorStop(0.88, '#3a4a63');
      sky.addColorStop(1, '#5a6878');

      stars = [];
      const starCount = Math.round((W * H) / 14000);
      for (let i = 0; i < starCount; i++) {
        stars.push({
          x: rnd() * W,
          y: rnd() * H * 0.62,
          s: rnd() < 0.12 ? 2 : 1,
          a: 0.15 + rnd() * 0.75,
          tw: 0.3 + rnd() * 1.5,
          ph: rnd() * Math.PI * 2
        });
      }

      clouds = [];
      for (let i = 0; i < 7; i++) {
        const puffs = [];
        const n = 3 + ((rnd() * 3) | 0);
        for (let j = 0; j < n; j++) {
          puffs.push({
            dx: j * 15 + rnd() * 12,
            dy: rnd() * 10 - 5,
            w: 18 + rnd() * 30,
            h: 7 + rnd() * 8
          });
        }
        clouds.push({
          x: rnd() * W,
          y: 24 + rnd() * H * 0.36,
          v: 3 + rnd() * 8,
          puffs: puffs,
          a: 0.03 + rnd() * 0.055
        });
      }

      groundH = Math.max(96, Math.min(180, H * 0.24));
      groundTop = H - groundH;

      trees = [];
      const treeCount = W > 900 ? 5 : 3;
      for (let i = 0; i < treeCount; i++) {
        const x = (W / (treeCount + 1)) * (i + 1) + (rnd() * 90 - 45);
        trees.push({
          x: Math.round(x / 16) * 16,
          h: 30 + ((rnd() * 42) | 0),
          w: 26 + ((rnd() * 18) | 0)
        });
      }

      farHill = [];
      nearHill = [];
      const step = 16;
      for (let x = 0; x <= W + step; x += step) {
        const t = x / Math.max(1, W);
        farHill.push({
          x,
          y: groundTop - 62 - Math.sin(t * 6.2) * 26 - Math.sin(t * 15.7 + 1.3) * 12 - rnd() * 8
        });
        nearHill.push({
          x,
          y: groundTop - 14 - Math.sin(t * 4.4 + 2.1) * 20 - Math.sin(t * 11.3) * 7 - rnd() * 6
        });
      }

      grassTiles = [];
      for (let x = 0; x < W; x += 16) {
        grassTiles.push({
          x,
          off: (rnd() * 5) | 0,
          tint: rnd()
        });
      }

      groundDots = [];
      for (let i = 0; i < Math.round(W * 0.6); i++) {
        groundDots.push({
          x: (rnd() * W) | 0,
          y: groundTop + 10 + ((rnd() * (groundH - 12)) | 0),
          c: rnd() < 0.55 ? 'rgba(0,0,0,0.22)' : 'rgba(255,255,255,0.05)'
        });
      }

      flies = [];
      for (let i = 0; i < 26; i++) {
        flies.push({
          x: rnd() * W,
          y: H * 0.35 + rnd() * H * 0.55,
          v: 5 + rnd() * 14,
          ph: rnd() * Math.PI * 2,
          s: rnd() < 0.3 ? 2 : 1
        });
      }

      moon = {
        x: W * 0.8,
        y: Math.max(54, H * 0.13),
        s: 34
      };
    }

    function drawStars(t) {
      for (let i = 0; i < stars.length; i++) {
        const s = stars[i];
        const tw = 0.55 + 0.45 * Math.sin(t * s.tw + s.ph);
        g.fillStyle = `rgba(214,226,255,${(s.a * tw).toFixed(3)})`;
        g.fillRect(s.x | 0, s.y | 0, s.s, s.s);
      }
    }

    function drawMoon() {
      const x = moon.x | 0;
      const y = moon.y | 0;
      const s = moon.s;
      const halo = g.createRadialGradient(x + s / 2, y + s / 2, 4, x + s / 2, y + s / 2, s * 2.4);
      halo.addColorStop(0, 'rgba(230,226,190,0.16)');
      halo.addColorStop(1, 'rgba(230,226,190,0)');
      g.fillStyle = halo;
      g.fillRect(x - s * 2, y - s * 2, s * 5, s * 5);
      g.fillStyle = '#e9e4c0';
      g.fillRect(x, y, s, s);
      g.fillStyle = '#d3cca2';
      g.fillRect(x + 6, y + 8, 6, 5);
      g.fillRect(x + 20, y + 5, 5, 4);
      g.fillRect(x + 14, y + 21, 7, 5);
      g.fillStyle = '#f6f2d8';
      g.fillRect(x, y, s, 2);
      g.fillRect(x, y, 2, s);
    }

    function drawClouds(t) {
      for (let i = 0; i < clouds.length; i++) {
        const cl = clouds[i];
        const speed = cl.v;
        const x = ((cl.x + t * speed) % (W + 220)) - 110;
        g.fillStyle = `rgba(150,168,196,${cl.a})`;
        for (let j = 0; j < cl.puffs.length; j++) {
          const p = cl.puffs[j];
          g.fillRect(Math.round(x + p.dx), Math.round(cl.y + p.dy), Math.round(p.w), Math.round(p.h));
        }
      }
    }

    function drawHill(points, color, baseY) {
      g.fillStyle = color;
      g.beginPath();
      g.moveTo(0, H);
      g.lineTo(points[0].x, points[0].y);
      for (let i = 1; i < points.length; i++) {
        g.lineTo(points[i].x, Math.round(points[i].y / 8) * 8);
      }
      g.lineTo(W, H);
      g.closePath();
      g.fill();
      if (baseY) {
        /* тонкая подсветка гребня */
        g.strokeStyle = 'rgba(255,255,255,0.03)';
        g.lineWidth = 1;
        g.beginPath();
        for (let i = 0; i < points.length; i++) {
          const px = points[i].x;
          const py = Math.round(points[i].y / 8) * 8;
          if (i === 0) g.moveTo(px, py);
          else g.lineTo(px, py);
        }
        g.stroke();
      }
    }

    function drawTree(tr) {
      const base = groundTop + 12;
      const top = base - tr.h;
      g.fillStyle = '#0a1112';
      g.fillRect(tr.x + 4, top, 6, tr.h);
      const lw = Math.round(tr.w / 8) * 8;
      const lx = tr.x + 7 - lw;
      const ly = top - 12;
      g.fillRect(lx, ly + 8, lw * 2, 16);
      g.fillRect(lx + 8, ly, lw * 2 - 16, 40);
      g.fillRect(lx + 16, ly + 4, lw * 2 - 32, 28);
    }

    function drawGround() {
      for (let i = 0; i < grassTiles.length; i++) {
        const tile = grassTiles[i];
        const top = groundTop - tile.off;
        g.fillStyle = tile.tint < 0.5 ? '#2b4523' : '#2f4a26';
        g.fillRect(tile.x, top, 16, 12 + tile.off);
        g.fillStyle = tile.tint < 0.5 ? '#41682f' : '#4a7434';
        g.fillRect(tile.x, top, 16, 3);
        g.fillStyle = 'rgba(0,0,0,0.16)';
        g.fillRect(tile.x, top + 3, 16, 1);
      }
      g.fillStyle = '#453020';
      g.fillRect(0, groundTop + 10, W, 40);
      g.fillStyle = '#242931';
      g.fillRect(0, groundTop + 50, W, Math.max(0, groundH - 46));
      g.fillStyle = 'rgba(0,0,0,0.28)';
      for (let x = 0; x < W; x += 16) {
        g.fillRect(x, groundTop + 10, 1, 40);
        g.fillRect(x + 8, groundTop + 50, 1, Math.max(0, groundH - 46));
      }
      for (let i = 0; i < groundDots.length; i++) {
        const dot = groundDots[i];
        g.fillStyle = dot.c;
        g.fillRect(dot.x, dot.y, 2, 2);
      }
    }

    function drawFlies(t) {
      for (let i = 0; i < flies.length; i++) {
        const f = flies[i];
        const x = f.x + Math.sin(t * 0.35 + f.ph) * 26;
        const y = f.y + Math.sin(t * 0.6 + f.ph * 1.7) * 14 + Math.sin(t * 0.13 + f.ph) * 8;
        const a = 0.18 + 0.5 * Math.abs(Math.sin(t * 0.8 + f.ph));
        g.fillStyle = `rgba(255,209,124,${a.toFixed(3)})`;
        g.fillRect(x | 0, y | 0, f.s, f.s);
      }
    }

    function frame(now) {
      const t = now * 0.001;

      g.fillStyle = sky;
      g.fillRect(0, 0, W, H);

      drawStars(t);
      drawMoon();
      drawClouds(t);

      drawHill(farHill, '#0a1420', false);
      drawHill(nearHill, '#0c1918', true);

      for (let i = 0; i < trees.length; i++) drawTree(trees[i]);

      drawGround();
      drawFlies(t);

      requestAnimationFrame(frame);
    }

    let resizeTimer = null;
    window.addEventListener('resize', function () {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(build, 160);
    });

    build();
    requestAnimationFrame(frame);
  }

  /* =======================================================================
     ПРАВИЛА И ОЧКИ
     ======================================================================= */

  function pickBlock() {
    let pool = BLOCKS.filter((b) => !state.used.has(b.id));
    if (pool.length === 0) {
      state.used.clear();
      pool = BLOCKS.slice();
    }
    // не повторяем предыдущий блок, если есть выбор
    const filtered = pool.filter((b) => b.id !== lastBlockId);
    const source = filtered.length ? filtered : pool;

    const rarities = Object.keys(RARITY);
    const totalWeight = rarities.reduce((sum, key) => sum + RARITY[key].weight, 0);
    for (let attempt = 0; attempt < 12; attempt++) {
      let roll = Math.random() * totalWeight;
      let chosen = rarities[0];
      for (let i = 0; i < rarities.length; i++) {
        roll -= RARITY[rarities[i]].weight;
        if (roll <= 0) {
          chosen = rarities[i];
          break;
        }
      }
      const options = source.filter((b) => b.rarity === chosen);
      if (options.length) return options[(Math.random() * options.length) | 0];
    }
    return source[(Math.random() * source.length) | 0];
  }

  function computeValue() {
    const r = state.round;
    if (!r) return 0;
    const raw = r.base * Math.pow(1 - HINT_PENALTY, r.hintsShown - 1);
    const floor = r.base * 0.35;
    return Math.round(Math.max(floor, raw) / 5) * 5;
  }

  function streakMultiplier(streak) {
    return 1 + 0.15 * Math.max(0, Math.min(streak - 1, 10));
  }

  function checkAnswer(raw, block) {
    const normalized = normalize(raw);
    if (!normalized) return false;
    const candidates = [block.name].concat(block.aliases || []).map(normalize);
    if (candidates.indexOf(normalized) !== -1) return true;
    // мягкая проверка опечаток
    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i];
      if (normalized.length >= 5 && c.length >= 5) {
        const dist = levenshtein(normalized, c);
        if (dist <= 1) return true;
        if (normalized.length >= 10 && c.length >= 10 && dist <= 2) return true;
      }
    }
    return false;
  }

  /* =======================================================================
     ОТРИСОВКА ИНТЕРФЕЙСА
     ======================================================================= */

  function renderHud() {
    el.best.textContent = fmt(state.best);
    el.hearts.innerHTML = '';
    for (let i = 0; i < MAX_HEARTS; i++) {
      const heart = document.createElement('span');
      heart.className = 'heart' + (i < state.hearts ? '' : ' lost');
      heart.textContent = '❤';
      el.hearts.appendChild(heart);
    }
  }

  function animateScore(target) {
    if (scoreRaf) cancelAnimationFrame(scoreRaf);
    const from = displayScore;
    const start = performance.now();
    const duration = 480;
    function step(now) {
      const p = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - p, 3);
      displayScore = Math.round(from + (target - from) * eased);
      el.score.textContent = fmt(displayScore);
      if (p < 1) scoreRaf = requestAnimationFrame(step);
    }
    scoreRaf = requestAnimationFrame(step);
  }

  function setScoreInstant(value) {
    if (scoreRaf) cancelAnimationFrame(scoreRaf);
    displayScore = value;
    el.score.textContent = fmt(value);
  }

  function drawPreview(mystery) {
    const canvas = el.preview;
    const g = canvas.getContext('2d');
    g.clearRect(0, 0, 16, 16);
    g.imageSmoothingEnabled = false;
    if (!state.round) return;
    g.drawImage(mystery ? getMysteryTexture() : getTexture(state.round.block), 0, 0);
  }

  function renderHints() {
    const r = state.round;
    if (!r) return;
    el.hints.innerHTML = '';
    for (let i = 0; i < r.block.hints.length; i++) {
      const li = document.createElement('li');
      if (i < r.hintsShown) {
        li.className = 'hint';
        const num = document.createElement('span');
        num.className = 'num';
        num.textContent = String(i + 1).padStart(2, '0');
        const text = document.createElement('span');
        text.textContent = r.block.hints[i];
        li.appendChild(num);
        li.appendChild(text);
      } else {
        li.className = 'hint locked';
        const num = document.createElement('span');
        num.className = 'num';
        num.textContent = '🔒';
        const text = document.createElement('span');
        text.append('Подсказка закрыта — нажми, чтобы открыть (');
        const penalty = document.createElement('span');
        penalty.className = 'num';
        penalty.textContent = '−35%';
        text.append(penalty, ' к награде)');
        li.appendChild(num);
        li.appendChild(text);
      }
      li.style.animationDelay = Math.min(i * 40, 120) + 'ms';
      el.hints.appendChild(li);
    }
    el.hintCounter.textContent = r.hintsShown + ' / ' + r.block.hints.length;
    el.hintBtn.disabled = r.hintsShown >= r.block.hints.length;
  }

  function renderValue() {
    if (!state.round) return;
    el.roundValue.textContent = fmt(computeValue());
  }

  function renderStreakBadge() {
    const mult = streakMultiplier(Math.max(1, state.streak + 1));
    el.streakBadge.innerHTML =
      '🔥 <span class="num">×' + mult.toFixed(2).replace(/0$/, '') + '</span>';
    el.streakBadge.style.color = state.streak > 0 ? '#ffb35c' : '#8f8a7e';
  }

  function setMessage(text, type) {
    el.message.textContent = text || '';
    el.message.className = 'message' + (type ? ' ' + type : '');
  }

  function prepareRound() {
    const block = pickBlock();
    lastBlockId = block.id;
    state.used.add(block.id);
    const base = RARITY[block.rarity].points;
    state.round = {
      block: block,
      base: base,
      hintsShown: 1,
      startTime: performance.now()
    };

    state.phase = state.phase === 'intro' ? 'intro' : 'playing';

    el.blockFrame.classList.remove('revealed');
    el.blockFrame.classList.add('mystery');
    el.playArea.classList.remove('hidden');
    el.revealArea.classList.add('hidden');
    el.answerInput.value = '';
    el.answerInput.disabled = false;
    setMessage('');

    const rarity = RARITY[block.rarity];
    el.rarityBadge.textContent = rarity.label;
    el.rarityBadge.style.color = rarity.color;

    renderHints();
    renderValue();
    renderStreakBadge();
    drawPreview(true);
  }

  function startRound() {
    prepareRound();
    state.phase = 'playing';
    el.answerInput.disabled = false;
    setTimeout(function () {
      if (state.phase === 'playing') el.answerInput.focus();
    }, 60);
  }

  function addHint() {
    if (state.phase !== 'playing' || !state.round) return;
    if (state.round.hintsShown >= state.round.block.hints.length) {
      setMessage('Все подсказки уже открыты.', 'info');
      return;
    }
    state.round.hintsShown++;
    renderHints();
    renderValue();
    sfx('hint');
    setMessage('Подсказка открыта. Награда снижена.', 'info');
  }

  function shakeElement(node, className) {
    node.classList.remove(className);
    // принудительный reflow, чтобы анимация перезапустилась
    void node.offsetWidth;
    node.classList.add(className);
    setTimeout(function () {
      node.classList.remove(className);
    }, 400);
  }

  function burstConfetti(block) {
    const frame = el.blockFrame;
    const colors = [
      RARITY[block.rarity].color,
      '#ffffff',
      block.colors.accent || '#7cc94b',
      block.colors.accent2 || '#ffcf5c'
    ];
    for (let i = 0; i < 22; i++) {
      const span = document.createElement('span');
      span.className = 'confetti';
      span.style.left = 15 + Math.random() * 70 + '%';
      span.style.top = 25 + Math.random() * 45 + '%';
      span.style.background = colors[i % colors.length];
      span.style.setProperty('--dx', Math.random() * 170 - 85 + 'px');
      span.style.animationDelay = Math.random() * 0.12 + 's';
      const size = 5 + Math.random() * 7;
      span.style.width = size + 'px';
      span.style.height = size + 'px';
      frame.appendChild(span);
      setTimeout(function () {
        span.remove();
      }, 1250);
    }
  }

  function addToCollection(block) {
    if (state.collection.has(block.id)) return;
    state.collection.add(block.id);
    const empty = el.collection.querySelector('.coll-empty');
    if (empty) empty.remove();

    const item = document.createElement('div');
    item.className = 'coll-item';
    item.title = block.name + ' — ' + RARITY[block.rarity].label;

    const canvas = document.createElement('canvas');
    canvas.width = 16;
    canvas.height = 16;
    const g = canvas.getContext('2d');
    g.imageSmoothingEnabled = false;
    g.drawImage(getTexture(block), 0, 0);
    item.appendChild(canvas);
    el.collection.appendChild(item);
    el.collectionCount.textContent = state.collection.size;
    el.collection.scrollTop = el.collection.scrollHeight;
  }

  function breakdownRow(label, value, className) {
    return (
      '<div class="breakdown-row' + (className ? ' ' + className : '') + '">' +
      '<span>' + label + '</span><b>' + value + '</b></div>'
    );
  }

  function revealRound(options) {
    const r = state.round;
    if (!r) return;
    const block = r.block;
    const rarity = RARITY[block.rarity];
    const win = !!options.win;
    const over = !!options.over;

    state.phase = 'reveal';

    el.blockFrame.classList.remove('mystery');
    el.blockFrame.classList.remove('revealed');
    if (win) {
      void el.blockFrame.offsetWidth;
      el.blockFrame.classList.add('revealed');
    }

    drawPreview(false);
    el.rarityBadge.textContent = rarity.label;
    el.rarityBadge.style.color = rarity.color;
    if (win) {
      el.streakBadge.innerHTML =
        '🔥 <span class="num">×' + options.mult.toFixed(2).replace(/0$/, '') + '</span>';
    }

    el.playArea.classList.add('hidden');
    el.revealArea.classList.remove('hidden');

    el.revealTitle.textContent = win ? 'Верно!' : over ? 'Сердца закончились' : 'Пропущено';
    el.revealTitle.className = 'reveal-title' + (win ? '' : ' bad');

    el.revealName.textContent = block.name;
    el.revealRarity.textContent = rarity.label;
    el.revealRarity.style.color = rarity.color;

    let html = '';
    if (win) {
      const value = options.value;
      const afterMult = Math.round(value * options.mult);
      html += breakdownRow('Стоимость блока', '+' + fmt(r.base));
      if (r.hintsShown > 1) {
        html += breakdownRow(
          'Подсказки (' + r.hintsShown + ' из ' + block.hints.length + ')',
          '−' + fmt(r.base - value)
        );
      }
      html += breakdownRow(
        'Серия <span class="num">×' + options.mult.toFixed(2).replace(/0$/, '') + '</span>',
        '+' + fmt(afterMult)
      );
      if (options.speed > 0) {
        html += breakdownRow('Бонус за скорость', '+' + fmt(options.speed));
      }
      html +=
        '<div class="breakdown-total"><span>Итого</span><b>+' +
        fmt(options.gained) +
        '</b></div>';
    } else {
      html += breakdownRow('Блок раскрыт', block.name);
      html += breakdownRow('Награда', '+0');
      html +=
        '<div class="breakdown-total"><span>Серия сброшена</span><b>−</b></div>';
    }
    el.breakdown.innerHTML = html;

    el.nextBtn.textContent = over ? 'Итоги' : 'Следующий блок →';

    setTimeout(function () {
      if (state.phase === 'reveal') el.nextBtn.focus();
    }, 80);

    if (win) {
      burstConfetti(block);
      sfx('correct');
    } else {
      sfx('skip');
    }
  }

  /* =======================================================================
     ДЕЙСТВИЯ
     ======================================================================= */

  function handleCorrect() {
    const r = state.round;
    const elapsed = (performance.now() - r.startTime) / 1000;
    const value = computeValue();

    state.streak++;
    state.bestStreak = Math.max(state.bestStreak, state.streak);
    const mult = streakMultiplier(state.streak);
    const speed = elapsed < 20 ? Math.round(value * 0.2 * (1 - elapsed / 20)) : 0;
    const gained = Math.round(value * mult) + speed;

    state.score += gained;
    state.solved++;
    addToCollection(r.block);
    if (state.score > state.best) {
      state.best = state.score;
      saveLS('blockguess.best', String(state.best));
    }
    animateScore(state.score);
    renderHud();
    renderStreakBadge();

    revealRound({
      win: true,
      value: value,
      mult: mult,
      speed: speed,
      gained: gained
    });
  }

  function handleWrong() {
    const r = state.round;
    state.hearts = Math.max(0, state.hearts - 1);
    state.streak = 0;
    sfx('wrong');
    renderHud();

    const lostHeart = el.hearts.children[state.hearts];
    if (lostHeart) lostHeart.classList.add('pulse');

    shakeElement(el.blockFrame, 'shake');
    shakeElement(el.answerInput, 'shake');
    el.answerInput.value = '';
    setMessage('Не то! Потеряно сердце ❤ Попробуй ещё.', 'bad');

    if (state.hearts <= 0) {
      state.phase = 'reveal';
      el.answerInput.disabled = true;
      setTimeout(function () {
        revealRound({ win: false, over: true });
      }, 420);
    } else {
      el.answerInput.focus();
    }
    renderStreakBadge();
  }

  function handleSkip() {
    if (state.phase !== 'playing') return;
    state.hearts = Math.max(0, state.hearts - 1);
    state.streak = 0;
    renderHud();
    renderStreakBadge();
    const lostHeart = el.hearts.children[state.hearts];
    if (lostHeart) lostHeart.classList.add('pulse');
    const over = state.hearts <= 0;
    revealRound({ win: false, over: over });
  }

  function onSubmit(event) {
    event.preventDefault();
    if (state.phase !== 'playing') return;
    const raw = el.answerInput.value.trim();
    if (!raw) {
      shakeElement(el.answerInput, 'shake');
      setMessage('Введи название блока.', 'info');
      return;
    }
    if (checkAnswer(raw, state.round.block)) {
      handleCorrect();
    } else {
      handleWrong();
    }
  }

  function onNext() {
    if (state.hearts <= 0) {
      showGameOver();
    } else {
      startRound();
    }
  }

  function rankFor(score) {
    if (score < 400) return 'Новичок-землекоп';
    if (score < 1000) return 'Шахтёр-стажёр';
    if (score < 2000) return 'Мастер кирки';
    if (score < 3500) return 'Знаток крафта';
    if (score < 5000) return 'Хранитель блоков';
    return 'Легенда Minecraft';
  }

  /* =======================================================================
     ТАБЛИЦА ЛИДЕРОВ (пока локально, в localStorage)
     ======================================================================= */

  function loadScores() {
    let raw;
    try {
      raw = JSON.parse(loadLS(SCORES_KEY, '[]'));
    } catch (e) {
      return [];
    }
    if (!Array.isArray(raw)) return [];

    const toInt = function (value) {
      const n = Number(value);
      return Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0;
    };
    const toDate = function (value) {
      const n = Number(value);
      return Number.isFinite(n) && n > 0 ? n : Date.now();
    };

    const byKey = new Map();
    raw.forEach(function (item) {
      if (!item || typeof item.name !== 'string') return;
      const name = cleanName(item.name);
      if (!name) return;
      const entry = {
        name: name,
        key: nameKey(name),
        score: toInt(item.score),
        solved: toInt(item.solved),
        streak: toInt(item.streak),
        date: toDate(item.date)
      };
      const prev = byKey.get(entry.key);
      if (
        !prev ||
        entry.score > prev.score ||
        (entry.score === prev.score && entry.date < prev.date)
      ) {
        byKey.set(entry.key, entry);
      }
    });

    const list = Array.from(byKey.values());
    list.sort(function (a, b) {
      return b.score - a.score || a.date - b.date;
    });
    return list.slice(0, MAX_STORED_SCORES);
  }

  function persistScores() {
    saveLS(
      SCORES_KEY,
      JSON.stringify(
        state.scores.map(function (e) {
          return {
            name: e.name,
            score: e.score,
            solved: e.solved,
            streak: e.streak,
            date: e.date
          };
        })
      )
    );
  }

  function saveScore(name, score, solved, streak) {
    const clean = cleanName(name) || 'Игрок';
    const key = nameKey(clean);
    let entry = state.scores.find(function (e) {
      return e.key === key;
    });
    let improved = false;

    if (entry) {
      if (score > entry.score) {
        entry.name = clean;
        entry.score = score;
        entry.solved = solved;
        entry.streak = streak;
        entry.date = Date.now();
        improved = true;
      }
    } else {
      entry = {
        name: clean,
        key: key,
        score: score,
        solved: solved,
        streak: streak,
        date: Date.now()
      };
      state.scores.push(entry);
      improved = true;
    }

    state.scores.sort(function (a, b) {
      return b.score - a.score || a.date - b.date;
    });
    state.scores = state.scores.slice(0, MAX_STORED_SCORES);
    persistScores();

    return {
      entry: entry,
      key: key,
      improved: improved,
      inTable: state.scores.some(function (e) {
        return e.key === key;
      })
    };
  }

  function renderStartMeta() {
    if (!el.startMeta) return;
    if (!state.scores.length) {
      el.startMeta.textContent = 'Рейтинг пока пуст — стань первым.';
      return;
    }
    const top = state.scores[0];
    el.startMeta.innerHTML =
      'Топ рейтинга: <b>' + fmt(top.score) + '</b> · ' + escapeHtml(top.name);
  }

  /* =======================================================================
     ОБЩИЙ РЕЙТИНГ (API СЕРВЕРА) И ЗАПАСНОЙ ЛОКАЛЬНЫЙ РЕЖИМ
     ======================================================================= */

  function getTelegramWebApp() {
    return (window.Telegram && window.Telegram.WebApp) || null;
  }

  function getTelegramInitData() {
    const tg = getTelegramWebApp();
    return tg && typeof tg.initData === 'string' ? tg.initData : '';
  }

  function getGuestId() {
    let id = parseInt(loadLS(GUEST_ID_KEY, '0'), 10);
    if (!Number.isSafeInteger(id) || id <= 0) {
      id = 900000000000 + Math.floor(Math.random() * 90000000000);
      saveLS(GUEST_ID_KEY, String(id));
    }
    return id;
  }

  function getPlayerTelegramId() {
    const tg = getTelegramWebApp();
    const user = tg && tg.initDataUnsafe && tg.initDataUnsafe.user;
    const id = user ? Number(user.id) : 0;
    if (Number.isSafeInteger(id) && id > 0) return id;
    return getGuestId();
  }

  function initTelegramWebApp() {
    const tg = getTelegramWebApp();
    if (!tg) return;
    try {
      if (typeof tg.ready === 'function') tg.ready();
    } catch (e) {
      /* игра работает и без SDK */
    }
  }

  function apiAvailable() {
    return location.protocol === 'http:' || location.protocol === 'https:';
  }

  function apiRequest(path, options) {
    if (typeof fetch !== 'function') {
      return Promise.reject(
        new Error('Браузер не поддерживает запросы к серверу рейтинга.')
      );
    }
    const opts = options || {};
    const headers = Object.assign({ Accept: 'application/json' }, opts.headers || {});
    const init = Object.assign({}, opts, { headers: headers });
    let timer = null;
    if (typeof AbortController !== 'undefined') {
      const controller = new AbortController();
      init.signal = controller.signal;
      timer = setTimeout(function () {
        controller.abort();
      }, 12000);
    }
    return fetch(path, init)
      .then(function (response) {
        return response.text().then(function (text) {
          let data = {};
          try {
            data = text ? JSON.parse(text) : {};
          } catch (e) {
            data = {};
          }
          if (!response.ok || !data || data.ok !== true) {
            const error = new Error(
              (data && data.error) || 'Сервис рейтинга недоступен. Попробуй позже.'
            );
            error.status = response.status;
            throw error;
          }
          return data;
        });
      })
      .catch(function (error) {
        if (error && error.name === 'AbortError') {
          throw new Error('Сервер рейтинга не ответил. Попробуй ещё раз.');
        }
        if (error && error.status) throw error;
        throw new Error('Нет связи с сервером рейтинга. Попробуй ещё раз.');
      })
      .then(
        function (data) {
          if (timer) clearTimeout(timer);
          return data;
        },
        function (error) {
          if (timer) clearTimeout(timer);
          throw error;
        }
      );
  }

  function mapCloudScores(rows) {
    return rows.map(function (row) {
      const id = Number(row && row.id);
      const hasId = Number.isFinite(id);
      return {
        id: hasId ? id : null,
        key: hasId ? 'cloud:' + id : '',
        name: cleanName(row && row.name) || 'Игрок',
        score: Math.max(0, Math.floor(Number(row && row.score) || 0)),
        solved: Math.max(0, Math.floor(Number(row && row.solved) || 0)),
        streak: Math.max(0, Math.floor(Number(row && row.best_streak) || 0)),
        date: Date.parse((row && row.updated_at) || '') || 0
      };
    });
  }

  function fetchCloudLeaderboard() {
    return apiRequest('/api/leaderboard').then(function (data) {
      return mapCloudScores(Array.isArray(data.leaderboard) ? data.leaderboard : []);
    });
  }

  function refreshCloudLeaderboard(options) {
    if (!apiAvailable()) return Promise.resolve(false);
    const reportError = !options || options.reportError !== false;
    return fetchCloudLeaderboard()
      .then(function (list) {
        state.cloudMode = true;
        state.cloudLoading = false;
        state.cloudError = '';
        state.scores = list;
        renderStartMeta();
        if (!el.leaderboardModal.classList.contains('hidden')) renderLeaderboard();
        return true;
      })
      .catch(function () {
        state.cloudLoading = false;
        if (state.cloudMode) {
          if (reportError) {
            state.cloudError =
              'Не удалось обновить рейтинг. Показаны последние загруженные данные.';
            if (!el.leaderboardModal.classList.contains('hidden')) renderLeaderboard();
          }
        } else {
          if (!el.leaderboardModal.classList.contains('hidden')) renderLeaderboard();
          renderStartMeta();
        }
        return false;
      });
  }

  function renderLeaderboard() {
    if (!el.leaderboardBody) return;
    if (el.lbSubtitle) {
      el.lbSubtitle.textContent = state.cloudMode
        ? 'Общий рейтинг игроков Telegram Mini App'
        : 'Локальный рейтинг на этом устройстве';
    }

    if (state.cloudLoading && !state.cloudMode) {
      el.leaderboardBody.innerHTML =
        '<div class="lb-empty"><span class="lb-empty-icon">⏳</span>' +
        '<p>Загружаем общий рейтинг…</p></div>';
      return;
    }

    const list = state.scores.slice(0, MAX_SHOWN_SCORES);
    const errorHtml = state.cloudError
      ? '<p class="lb-error" role="status">' + escapeHtml(state.cloudError) + '</p>'
      : '';

    if (!list.length) {
      el.leaderboardBody.innerHTML =
        '<div class="lb-empty"><span class="lb-empty-icon">🏆</span>' +
        '<p>Пока пусто. Сыграй первым и попади в таблицу!</p></div>' + errorHtml;
      return;
    }

    const rows = list
      .map(function (entry, index) {
        const place = index + 1;
        const classes = ['lb-row'];
        if (place <= 3) classes.push('top-' + place);
        const highlighted = state.cloudMode
          ? entry.id !== null && state.lastSavedId !== null && entry.id === state.lastSavedId
          : !!state.lastSavedKey && entry.key === state.lastSavedKey;
        if (highlighted) classes.push('is-new');
        return (
          '<tr class="' + classes.join(' ') + '">' +
          '<td class="lb-place"><span class="num">' + place + '</span></td>' +
          '<td class="lb-name" title="' + escapeHtml(entry.name) + '">' +
          escapeHtml(entry.name) +
          '</td>' +
          '<td class="lb-score"><span class="num">' + fmt(entry.score) + '</span></td>' +
          '<td class="lb-solved"><span class="num">' + fmt(entry.solved) + '</span></td>' +
          '</tr>'
        );
      })
      .join('');

    el.leaderboardBody.innerHTML =
      '<table class="lb-table" aria-label="Таблица лидеров">' +
      '<thead><tr>' +
      '<th class="lb-place">#</th>' +
      '<th>Игрок</th>' +
      '<th class="lb-score">Очки</th>' +
      '<th class="lb-solved">Блоки</th>' +
      '</tr></thead>' +
      '<tbody>' +
      rows +
      '</tbody>' +
      '</table>' +
      '<p class="lb-note">' +
      (state.cloudMode
        ? 'Лучший результат каждого игрока. Общий рейтинг Telegram Mini App.'
        : 'Лучший результат каждого имени. Таблица хранится на этом устройстве.') +
      '</p>' +
      errorHtml;
  }

  function openLeaderboard(opener) {
    state.leaderboardReturnFocus = opener || document.activeElement;
    state.cloudError = '';
    if (state.cloudMode) {
      renderLeaderboard();
      refreshCloudLeaderboard({ reportError: true });
    } else if (apiAvailable()) {
      state.cloudLoading = true;
      renderLeaderboard();
      refreshCloudLeaderboard({ reportError: false });
    } else {
      state.cloudLoading = false;
      renderLeaderboard();
    }
    el.leaderboardModal.classList.remove('hidden');
    setTimeout(function () {
      if (!el.leaderboardModal.classList.contains('hidden')) {
        el.closeLeaderboardBtn.focus();
      }
    }, 40);
  }

  function closeLeaderboard() {
    el.leaderboardModal.classList.add('hidden');
    const target = state.leaderboardReturnFocus;
    state.leaderboardReturnFocus = null;
    if (target && target !== document.body && target.offsetParent !== null) {
      target.focus();
    } else {
      el.startBtn.focus();
    }
  }

  function saveScoreLocal(name) {
    const result = saveScore(name, state.score, state.solved, state.bestStreak);

    state.scoreSaved = true;
    state.lastSavedKey = result.key;
    state.lastSavedId = null;

    el.playerName.value = name;
    el.playerName.disabled = true;
    el.saveScoreBtn.disabled = true;

    const rank =
      state.scores.findIndex(function (e) {
        return e.key === result.key;
      }) + 1;
    let message;
    let cls = 'info';

    if (!result.inTable) {
      message = 'Результат не попал в топ-20 — таблица заполнена.';
    } else if (!result.improved) {
      message =
        'В таблице остался твой лучший результат: ' +
        fmt(result.entry.score) +
        ' очков' +
        (rank ? ' (место ' + rank + ').' : '.');
    } else if (rank > MAX_SHOWN_SCORES) {
      message = 'Сохранено! В топ-10 пока не попал — место ' + rank + '.';
      cls = 'good';
    } else {
      message = 'Сохранено! Место в таблице: ' + rank + '.';
      cls = 'good';
    }

    el.saveScoreBtn.textContent =
      result.improved && result.inTable ? 'Сохранено' : 'Готово';
    el.saveScoreMsg.textContent = message;
    el.saveScoreMsg.className = 'save-score-msg ' + cls;

    renderStartMeta();
    renderLeaderboard();
    sfx(result.improved ? 'correct' : 'click');
    el.restartBtn.focus();
  }

  function saveScoreCloud(name) {
    state.savingScore = true;
    el.playerName.disabled = true;
    el.saveScoreBtn.disabled = true;
    el.saveScoreBtn.textContent = 'Сохраняем…';
    el.restartBtn.disabled = true;
    el.overLeaderboardBtn.disabled = true;
    el.saveScoreMsg.textContent = '';
    el.saveScoreMsg.className = 'save-score-msg';

    const payload = {
      initData: getTelegramInitData(),
      telegram_id: getPlayerTelegramId(),
      name: name,
      score: state.score,
      solved: state.solved,
      best_streak: state.bestStreak
    };

    apiRequest('/api/score', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify(payload)
    })
      .then(function (data) {
        const entry = data.entry || {};
        const improved = !!data.improved;
        const savedId = Number(entry.id);

        state.savingScore = false;
        state.scoreSaved = true;
        state.cloudMode = true;
        state.cloudLoading = false;
        state.cloudError = '';
        state.lastSavedKey = null;
        state.lastSavedId = Number.isFinite(savedId) ? savedId : null;

        let rank = 0;
        const hasList = Array.isArray(data.leaderboard);
        if (hasList) {
          state.scores = mapCloudScores(data.leaderboard);
          if (state.lastSavedId !== null) {
            const idx = state.scores.findIndex(function (e) {
              return e.id === state.lastSavedId;
            });
            if (idx >= 0) rank = idx + 1;
          }
        }

        let message;
        let cls = 'info';
        if (!improved) {
          message =
            'В таблице остался твой лучший результат: ' +
            fmt(Number(entry.score) || 0) +
            ' очков' +
            (rank ? ' (место ' + rank + ').' : '.');
        } else if (rank) {
          message = 'Сохранено! Место в таблице: ' + rank + '.';
          cls = 'good';
        } else {
          message = hasList
            ? 'Сохранено! В топ-10 пока не попал.'
            : 'Сохранено! Результат записан в общий рейтинг.';
          cls = 'good';
        }

        el.playerName.value = name;
        el.playerName.disabled = true;
        el.saveScoreBtn.disabled = true;
        el.saveScoreBtn.textContent = improved ? 'Сохранено' : 'Готово';
        el.restartBtn.disabled = false;
        el.overLeaderboardBtn.disabled = false;
        el.saveScoreMsg.textContent = message;
        el.saveScoreMsg.className = 'save-score-msg ' + cls;

        renderStartMeta();
        renderLeaderboard();
        sfx(improved ? 'correct' : 'click');
        el.restartBtn.focus();

        if (!hasList) refreshCloudLeaderboard({ reportError: false });
      })
      .catch(function (error) {
        state.savingScore = false;
        el.playerName.disabled = false;
        el.saveScoreBtn.disabled = false;
        el.saveScoreBtn.textContent = 'Сохранить';
        el.restartBtn.disabled = false;
        el.overLeaderboardBtn.disabled = false;
        el.saveScoreMsg.textContent =
          (error && error.message) || 'Не удалось сохранить результат. Попробуй ещё раз.';
        el.saveScoreMsg.className = 'save-score-msg bad';
      });
  }

  function onSaveScore(event) {
    event.preventDefault();
    if (state.scoreSaved || state.savingScore || state.score <= 0) return;

    const name = cleanName(el.playerName.value) || 'Игрок';
    state.playerName = name;
    saveLS(PLAYER_KEY, name);
    el.playerName.value = name;

    if (state.cloudMode) {
      saveScoreCloud(name);
    } else {
      saveScoreLocal(name);
    }
  }

  function showGameOver() {
    state.phase = 'over';
    state.scoreSaved = false;
    state.savingScore = false;
    el.finalScore.textContent = fmt(state.score);
    el.finalSolved.textContent = fmt(state.solved);
    el.finalStreak.textContent = fmt(state.bestStreak);
    el.finalBest.textContent = fmt(state.best);
    el.overRank.textContent = rankFor(state.score);

    const canSave = state.score > 0;
    el.saveScoreForm.classList.toggle('hidden', !canSave);
    el.playerName.value = state.playerName || '';
    el.playerName.disabled = false;
    el.saveScoreBtn.disabled = false;
    el.saveScoreBtn.textContent = 'Сохранить';
    el.restartBtn.disabled = false;
    el.overLeaderboardBtn.disabled = false;
    el.saveScoreMsg.textContent = '';
    el.saveScoreMsg.className = 'save-score-msg';

    el.gameOverModal.classList.remove('hidden');
    sfx('over');

    setTimeout(function () {
      if (state.phase !== 'over') return;
      if (!el.leaderboardModal.classList.contains('hidden')) return;
      const finePointer =
        !window.matchMedia || window.matchMedia('(pointer: fine)').matches;
      if (canSave && finePointer) {
        el.playerName.focus();
      } else {
        el.restartBtn.focus();
      }
    }, 60);
  }

  function restartGame() {
    state.score = 0;
    state.hearts = MAX_HEARTS;
    state.streak = 0;
    state.bestStreak = 0;
    state.solved = 0;
    state.collection = new Set();
    state.used = new Set();
    state.round = null;
    state.phase = 'playing';
    state.scoreSaved = false;
    state.savingScore = false;
    state.lastSavedKey = null;
    state.lastSavedId = null;
    state.cloudError = '';
    el.restartBtn.disabled = false;
    el.overLeaderboardBtn.disabled = false;
    lastBlockId = null;
    setScoreInstant(0);
    renderHud();
    el.collection.innerHTML = '<span class="coll-empty">Угаданные блоки будут появляться здесь…</span>';
    el.collectionCount.textContent = '0';
    el.gameOverModal.classList.add('hidden');
    startRound();
  }

  function openIntro(showRules) {
    el.startBtn.textContent = state.phase === 'intro' ? 'Играть' : 'Продолжить';
    el.introModal.classList.remove('hidden');
    if (showRules) el.rulesDetails.open = true;
    renderStartMeta();
    setTimeout(function () {
      if (!el.introModal.classList.contains('hidden') &&
          el.leaderboardModal.classList.contains('hidden')) {
        el.startBtn.focus();
      }
    }, 50);
  }

  function closeIntro() {
    el.introModal.classList.add('hidden');
    if (state.phase === 'intro') {
      state.phase = 'playing';
      state.round.startTime = performance.now();
      el.answerInput.focus();
    } else if (state.phase === 'playing') {
      el.answerInput.focus();
    }
  }

  function updateSoundButton() {
    el.soundBtn.textContent = state.muted ? '🔇' : '🔊';
    el.soundBtn.setAttribute('aria-label', state.muted ? 'Включить звук' : 'Выключить звук');
    el.soundBtn.title = state.muted ? 'Включить звук' : 'Выключить звук';
  }

  /* =======================================================================
     ИНИЦИАЛИЗАЦИЯ
     ======================================================================= */

  function drawBrandIcon() {
    const block = BLOCKS.find(function (b) {
      return b.id === 'grass_block';
    });
    if (!block) return;
    [el.brandIcon, el.startIcon].forEach(function (canvas) {
      if (!canvas) return;
      const g = canvas.getContext('2d');
      g.imageSmoothingEnabled = false;
      g.clearRect(0, 0, 16, 16);
      g.drawImage(getTexture(block), 0, 0);
    });
  }

  function init() {
    cacheElements();

    state.best = parseInt(loadLS('blockguess.best', '0'), 10) || 0;
    state.muted = loadLS('blockguess.muted', '0') === '1';
    state.scores = loadScores();
    state.playerName = cleanName(loadLS(PLAYER_KEY, '')) || '';

    setScoreInstant(0);
    renderHud();
    updateSoundButton();
    drawBrandIcon();
    initBackground();

    /* события */
    el.answerForm.addEventListener('submit', onSubmit);
    el.hintBtn.addEventListener('click', addHint);
    el.skipBtn.addEventListener('click', handleSkip);
    el.nextBtn.addEventListener('click', onNext);
    el.startBtn.addEventListener('click', function () {
      sfx('click');
      closeIntro();
    });
    el.helpBtn.addEventListener('click', function () {
      openIntro(true);
    });
    el.restartBtn.addEventListener('click', function () {
      sfx('click');
      restartGame();
    });
    el.introLeaderboardBtn.addEventListener('click', function () {
      sfx('click');
      openLeaderboard(el.introLeaderboardBtn);
    });
    el.overLeaderboardBtn.addEventListener('click', function () {
      sfx('click');
      openLeaderboard(el.overLeaderboardBtn);
    });
    el.closeLeaderboardBtn.addEventListener('click', function () {
      sfx('click');
      closeLeaderboard();
    });
    el.saveScoreForm.addEventListener('submit', onSaveScore);
    el.soundBtn.addEventListener('click', function () {
      state.muted = !state.muted;
      saveLS('blockguess.muted', state.muted ? '1' : '0');
      updateSoundButton();
      if (!state.muted) sfx('click');
    });
    el.answerInput.addEventListener('input', function () {
      if (el.message.classList.contains('bad') || el.message.classList.contains('info')) {
        setMessage('');
      }
    });

    document.addEventListener('keydown', function (event) {
      if (event.key !== 'Escape') return;
      if (!el.leaderboardModal.classList.contains('hidden')) {
        closeLeaderboard();
        return;
      }
      if (!el.introModal.classList.contains('hidden') && state.phase !== 'intro') {
        closeIntro();
      }
    });

    /* подсказка по клику на заблокированную */
    el.hints.addEventListener('click', function (event) {
      const locked = event.target.closest('.hint.locked');
      if (locked && state.phase === 'playing') addHint();
    });

    initTelegramWebApp();
    openIntro();
    prepareRound();
    refreshCloudLeaderboard({ reportError: false });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
