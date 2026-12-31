/* ============================================================
 * lx-utils.js —— 洛雪音源脚本运行时工具库（浏览器端自研精简实现）
 * ------------------------------------------------------------
 * 背景（v2.0.7）：车机诊断显示 9 个音源脚本在车机上加载即崩，
 * 错误全部是 `Cannot read property 'crypto' / 'buffer' / 'name' of undefined`。
 * 原因不是音源失效，而是这些脚本依赖洛雪桌面版运行时提供的
 *   globalThis.lx.utils.crypto  (md5 / aesEncrypt / rsaEncrypt / randomBytes)
 *   globalThis.lx.utils.buffer  (from / bufToString)
 *   globalThis.lx.currentScriptInfo (name / description / version ...)
 * 桌面版是 Node 环境自带这些能力，车机 WebView(Chrome74) 没有 → 脚本一进
 * 就抛错、一个音源都不注册。本文件用纯 JS 补齐，使同一批脚本在车机可用。
 *
 * 提供：window.__LX_UTILS__ = { crypto: {md5, sha1, aesEncrypt, rsaEncrypt, randomBytes},
 *                              buffer: {from, bufToString} }
 * ============================================================ */
(function (global) {
  'use strict';

  // ---------------- 基础编码 ----------------
  function utf8Bytes(str) {
    var s = String(str);
    var out = [];
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
      else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
        var c2 = s.charCodeAt(i + 1);
        if (c2 >= 0xdc00 && c2 <= 0xdfff) {
          var cp = ((c - 0xd800) << 10) + (c2 - 0xdc00) + 0x10000;
          out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
          i++;
          continue;
        }
        out.push(0xef, 0xbf, 0xbd);
      } else if (c >= 0xdc00 && c <= 0xdfff) out.push(0xef, 0xbf, 0xbd);
      else out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
    }
    return new Uint8Array(out);
  }

  function bytesToUtf8(bytes) {
    var out = '';
    var i = 0;
    while (i < bytes.length) {
      var b = bytes[i++];
      if (b < 0x80) out += String.fromCharCode(b);
      else if (b >= 0xc0 && b < 0xe0) out += String.fromCharCode(((b & 0x1f) << 6) | (bytes[i++] & 0x3f));
      else if (b >= 0xe0 && b < 0xf0) {
        out += String.fromCharCode(((b & 0x0f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f));
      } else {
        var cp = ((b & 0x07) << 18) | ((bytes[i++] & 0x3f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f);
        cp -= 0x10000;
        out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
      }
    }
    return out;
  }

  var B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  function bytesToBase64(bytes) {
    var out = '';
    var i;
    for (i = 0; i + 2 < bytes.length; i += 3) {
      var n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
      out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + B64[(n >> 6) & 63] + B64[n & 63];
    }
    var rest = bytes.length - i;
    if (rest === 1) {
      var a = bytes[i] << 16;
      out += B64[(a >> 18) & 63] + B64[(a >> 12) & 63] + '==';
    } else if (rest === 2) {
      var b = (bytes[i] << 16) | (bytes[i + 1] << 8);
      out += B64[(b >> 18) & 63] + B64[(b >> 12) & 63] + B64[(b >> 6) & 63] + '=';
    }
    return out;
  }

  function base64ToBytes(str) {
    var s = String(str).replace(/[^A-Za-z0-9+/=]/g, '');
    var out = [];
    for (var i = 0; i < s.length; i += 4) {
      var c1 = B64.indexOf(s[i]);
      var c2 = B64.indexOf(s[i + 1]);
      var c3 = s[i + 2] === '=' ? -1 : B64.indexOf(s[i + 2]);
      var c4 = s[i + 3] === '=' ? -1 : B64.indexOf(s[i + 3]);
      out.push((c1 << 2) | (c2 >> 4));
      if (c3 >= 0) out.push(((c2 & 15) << 4) | (c3 >> 2));
      if (c4 >= 0) out.push(((c3 & 3) << 6) | c4);
    }
    return new Uint8Array(out);
  }

  function bytesToHex(bytes) {
    var out = '';
    for (var i = 0; i < bytes.length; i++) out += (bytes[i] < 16 ? '0' : '') + bytes[i].toString(16);
    return out;
  }

  function hexToBytes(hex) {
    var s = String(hex).replace(/[^0-9a-fA-F]/g, '');
    var out = new Uint8Array(s.length >> 1);
    for (var i = 0; i < out.length; i++) out[i] = parseInt(s.substr(i * 2, 2), 16);
    return out;
  }

  function toBytes(data) {
    if (data == null) return new Uint8Array(0);
    if (data instanceof Uint8Array) return data;
    if (typeof ArrayBuffer !== 'undefined' && data instanceof ArrayBuffer) return new Uint8Array(data);
    if (Array.isArray(data)) return new Uint8Array(data);
    if (typeof data === 'string') return utf8Bytes(data);
    if (data.buffer && typeof data.byteLength === 'number') return new Uint8Array(data.buffer, data.byteOffset || 0, data.byteLength);
    return utf8Bytes(String(data));
  }

  // ---------------- MD5 ----------------
  var MD5_S = [7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21];
  var MD5_K = (function () {
    var k = [];
    for (var i = 0; i < 64; i++) k.push(Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) | 0);
    return k;
  })();

  function md5(input) {
    var msg = toBytes(input);
    var len = msg.length;
    var padLen = (((len + 8) >> 6) + 1) << 6;
    var buf = new Uint8Array(padLen);
    buf.set(msg);
    buf[len] = 0x80;
    var bitLo = (len << 3) >>> 0;
    var bitHi = Math.floor(len / 536870912) >>> 0;
    buf[padLen - 8] = bitLo & 0xff; buf[padLen - 7] = (bitLo >>> 8) & 0xff;
    buf[padLen - 6] = (bitLo >>> 16) & 0xff; buf[padLen - 5] = (bitLo >>> 24) & 0xff;
    buf[padLen - 4] = bitHi & 0xff; buf[padLen - 3] = (bitHi >>> 8) & 0xff;

    var a0 = 0x67452301, b0 = 0xefcdab89 | 0, c0 = 0x98badcfe | 0, d0 = 0x10325476;
    var M = new Array(16);
    for (var off = 0; off < padLen; off += 64) {
      for (var i = 0; i < 16; i++) {
        M[i] = buf[off + i * 4] | (buf[off + i * 4 + 1] << 8) | (buf[off + i * 4 + 2] << 16) | (buf[off + i * 4 + 3] << 24);
      }
      var A = a0, B = b0, C = c0, D = d0;
      for (var j = 0; j < 64; j++) {
        var F, g;
        if (j < 16) { F = (B & C) | (~B & D); g = j; }
        else if (j < 32) { F = (D & B) | (~D & C); g = (5 * j + 1) & 15; }
        else if (j < 48) { F = B ^ C ^ D; g = (3 * j + 5) & 15; }
        else { F = C ^ (B | ~D); g = (7 * j) & 15; }
        F = (F + A + MD5_K[j] + M[g]) | 0;
        A = D;
        D = C;
        C = B;
        B = (B + ((F << MD5_S[j]) | (F >>> (32 - MD5_S[j])))) | 0;
      }
      a0 = (a0 + A) | 0; b0 = (b0 + B) | 0; c0 = (c0 + C) | 0; d0 = (d0 + D) | 0;
    }
    var words = [a0, b0, c0, d0];
    var out = new Uint8Array(16);
    for (var w = 0; w < 4; w++) {
      out[w * 4] = words[w] & 0xff;
      out[w * 4 + 1] = (words[w] >>> 8) & 0xff;
      out[w * 4 + 2] = (words[w] >>> 16) & 0xff;
      out[w * 4 + 3] = (words[w] >>> 24) & 0xff;
    }
    return bytesToHex(out);
  }

  // ---------------- SHA-1 / SHA-256（少量脚本用它做签名） ----------------
  function sha1(input) {
    var msg = toBytes(input);
    var len = msg.length;
    var padLen = (((len + 8) >> 6) + 1) << 6;
    var buf = new Uint8Array(padLen);
    buf.set(msg);
    buf[len] = 0x80;
    var bits = len * 8;
    var hi = Math.floor(bits / 4294967296);
    var lo = bits >>> 0;
    buf[padLen - 8] = (hi >>> 24) & 0xff; buf[padLen - 7] = (hi >>> 16) & 0xff;
    buf[padLen - 6] = (hi >>> 8) & 0xff; buf[padLen - 5] = hi & 0xff;
    buf[padLen - 4] = (lo >>> 24) & 0xff; buf[padLen - 3] = (lo >>> 16) & 0xff;
    buf[padLen - 2] = (lo >>> 8) & 0xff; buf[padLen - 1] = lo & 0xff;

    var h0 = 0x67452301, h1 = 0xefcdab89 | 0, h2 = 0x98badcfe | 0, h3 = 0x10325476, h4 = 0xc3d2e1f0 | 0;
    var W = new Array(80);
    for (var off = 0; off < padLen; off += 64) {
      for (var i = 0; i < 16; i++) {
        W[i] = (buf[off + i * 4] << 24) | (buf[off + i * 4 + 1] << 16) | (buf[off + i * 4 + 2] << 8) | buf[off + i * 4 + 3];
      }
      for (var t = 16; t < 80; t++) {
        var x = W[t - 3] ^ W[t - 8] ^ W[t - 14] ^ W[t - 16];
        W[t] = (x << 1) | (x >>> 31);
      }
      var a = h0, b = h1, c = h2, d = h3, e = h4;
      for (var k = 0; k < 80; k++) {
        var f, kk;
        if (k < 20) { f = (b & c) | (~b & d); kk = 0x5a827999; }
        else if (k < 40) { f = b ^ c ^ d; kk = 0x6ed9eba1; }
        else if (k < 60) { f = (b & c) | (b & d) | (c & d); kk = 0x8f1bbcdc | 0; }
        else { f = b ^ c ^ d; kk = 0xca62c1d6 | 0; }
        var tmp = (((a << 5) | (a >>> 27)) + f + e + kk + W[k]) | 0;
        e = d; d = c; c = (b << 30) | (b >>> 2); b = a; a = tmp;
      }
      h0 = (h0 + a) | 0; h1 = (h1 + b) | 0; h2 = (h2 + c) | 0; h3 = (h3 + d) | 0; h4 = (h4 + e) | 0;
    }
    var out = new Uint8Array(20);
    [h0, h1, h2, h3, h4].forEach(function (h, idx) {
      out[idx * 4] = (h >>> 24) & 0xff; out[idx * 4 + 1] = (h >>> 16) & 0xff;
      out[idx * 4 + 2] = (h >>> 8) & 0xff; out[idx * 4 + 3] = h & 0xff;
    });
    return bytesToHex(out);
  }

  // ---------------- AES（128/192/256，ECB/CBC，PKCS7） ----------------
  var SBOX = new Uint8Array(256);
  var INV_SBOX = new Uint8Array(256);
  (function () {
    var p = 1, q = 1;
    do {
      p = p ^ ((p << 1) & 0xff) ^ ((p & 0x80) ? 0x1b : 0);
      p &= 0xff;
      q ^= q << 1; q &= 0xff; q ^= q << 2; q &= 0xff; q ^= q << 4; q &= 0xff;
      if (q & 0x80) q ^= 0x09;
      var x = q ^ (((q << 1) | (q >>> 7)) & 0xff) ^ (((q << 2) | (q >>> 6)) & 0xff)
        ^ (((q << 3) | (q >>> 5)) & 0xff) ^ (((q << 4) | (q >>> 4)) & 0xff);
      SBOX[p] = (x ^ 0x63) & 0xff;
    } while (p !== 1);
    SBOX[0] = 0x63;
    for (var i = 0; i < 256; i++) INV_SBOX[SBOX[i]] = i;
  })();

  function xtime(b) { return ((b << 1) ^ ((b & 0x80) ? 0x1b : 0)) & 0xff; }
  function mul(a, b) {
    var r = 0;
    while (b) {
      if (b & 1) r ^= a;
      a = xtime(a);
      b >>= 1;
    }
    return r & 0xff;
  }

  function expandKey(key) {
    var nk = key.length / 4;
    if (nk !== 4 && nk !== 6 && nk !== 8) throw new Error('AES key 长度必须为 16/24/32 字节，当前 ' + key.length);
    var nr = nk + 6;
    var w = [];
    var i;
    for (i = 0; i < nk; i++) w.push([key[i * 4], key[i * 4 + 1], key[i * 4 + 2], key[i * 4 + 3]]);
    var rcon = 1;
    for (i = nk; i < 4 * (nr + 1); i++) {
      var temp = w[i - 1].slice();
      if (i % nk === 0) {
        temp.push(temp.shift());
        temp = temp.map(function (b) { return SBOX[b]; });
        temp[0] ^= rcon;
        rcon = xtime(rcon);
      } else if (nk > 6 && i % nk === 4) {
        temp = temp.map(function (b) { return SBOX[b]; });
      }
      w.push(w[i - nk].map(function (b, idx) { return b ^ temp[idx]; }));
    }
    return { w: w, nr: nr };
  }

  function encryptBlock(state, ks) {
    var w = ks.w, nr = ks.nr;
    var s = state.slice();
    var r, i;
    function addRoundKey(round) {
      for (i = 0; i < 4; i++) {
        for (var c = 0; c < 4; c++) s[c * 4 + i] ^= w[round * 4 + c][i];
      }
    }
    addRoundKey(0);
    for (r = 1; r <= nr; r++) {
      for (i = 0; i < 16; i++) s[i] = SBOX[s[i]];
      // ShiftRows（列主序：s[c*4+i]）
      var t = new Array(16);
      for (var c2 = 0; c2 < 4; c2++) {
        for (var row = 0; row < 4; row++) t[c2 * 4 + row] = s[((c2 + row) % 4) * 4 + row];
      }
      s = t;
      if (r !== nr) {
        for (var cc = 0; cc < 4; cc++) {
          var a0 = s[cc * 4], a1 = s[cc * 4 + 1], a2 = s[cc * 4 + 2], a3 = s[cc * 4 + 3];
          s[cc * 4] = mul(a0, 2) ^ mul(a1, 3) ^ a2 ^ a3;
          s[cc * 4 + 1] = a0 ^ mul(a1, 2) ^ mul(a2, 3) ^ a3;
          s[cc * 4 + 2] = a0 ^ a1 ^ mul(a2, 2) ^ mul(a3, 3);
          s[cc * 4 + 3] = mul(a0, 3) ^ a1 ^ a2 ^ mul(a3, 2);
        }
      }
      addRoundKey(r);
    }
    return s;
  }

  function pkcs7Pad(bytes, blockSize) {
    var pad = blockSize - (bytes.length % blockSize);
    if (pad === 0) pad = blockSize;
    var out = new Uint8Array(bytes.length + pad);
    out.set(bytes);
    for (var i = 0; i < pad; i++) out[bytes.length + i] = pad;
    return out;
  }

  function aesEncrypt(data, mode, key, iv) {
    var m = String(mode || 'cbc').toLowerCase();
    var useCbc = m.indexOf('cbc') >= 0;
    var keyBytes = typeof key === 'string' ? utf8Bytes(key) : toBytes(key);
    var ivBytes = typeof iv === 'string' ? utf8Bytes(iv) : toBytes(iv);
    if (!keyBytes.length) throw new Error('AES key 为空');
    if (useCbc) {
      if (!ivBytes.length) ivBytes = new Uint8Array(16);
      if (ivBytes.length > 16) ivBytes = ivBytes.slice(0, 16);
      else if (ivBytes.length < 16) {
        var padded = new Uint8Array(16);
        padded.set(ivBytes);
        ivBytes = padded;
      }
    }
    var ks = expandKey(keyBytes);
    var plain = pkcs7Pad(toBytes(data), 16);
    var out = new Uint8Array(plain.length);
    var prev = ivBytes;
    for (var off = 0; off < plain.length; off += 16) {
      var block = new Array(16);
      for (var i = 0; i < 16; i++) block[i] = plain[off + i] ^ (useCbc ? prev[i] : 0);
      var enc = encryptBlock(block, ks);
      for (var j = 0; j < 16; j++) out[off + j] = enc[j];
      prev = out.subarray(off, off + 16);
    }
    return out.buffer;
  }

  // ---------------- RSA（PKCS#1 v1.5，仅加密方向） ----------------
  function pemToDer(pem) {
    var s = String(pem || '').replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
    return base64ToBytes(s);
  }

  function readDerLen(b, i) {
    var len = b[i++];
    if (len & 0x80) {
      var n = len & 0x7f;
      len = 0;
      for (var k = 0; k < n; k++) len = (len << 8) | b[i++];
    }
    return { len: len, next: i };
  }

  function bytesToBigInt(bytes) {
    var hex = bytesToHex(bytes) || '0';
    if (typeof BigInt === 'function') return BigInt('0x' + hex);
    var v = 0;
    for (var i = 0; i < bytes.length; i++) v = v * 256 + bytes[i];
    return v;
  }

  function bigIntToBytes(n, len) {
    var hex = n.toString(16);
    if (hex.length % 2) hex = '0' + hex;
    var out = hexToBytes(hex);
    if (len && out.length < len) {
      var p = new Uint8Array(len);
      p.set(out, len - out.length);
      return p;
    }
    return out;
  }

  function modPow(base, exp, mod) {
    if (typeof BigInt === 'function') {
      var b = BigInt(base), e = BigInt(exp), m = BigInt(mod);
      var r = BigInt(1);
      b = b % m;
      while (e > BigInt(0)) {
        if (e & BigInt(1)) r = (r * b) % m;
        b = (b * b) % m;
        e >>= BigInt(1);
      }
      return r;
    }
    var r2 = 1;
    base = base % mod;
    while (exp > 0) {
      if (exp & 1) r2 = (r2 * base) % mod;
      base = (base * base) % mod;
      exp = Math.floor(exp / 2);
    }
    return r2;
  }

  function parseRsaPublicKey(pem) {
    var der = pemToDer(pem);
    var i = 0;
    if (der[i++] !== 0x30) throw new Error('RSA 公钥格式不支持');
    var seqLen = readDerLen(der, i);
    i = seqLen.next;
    // SPKI：SEQUENCE { AlgorithmIdentifier, BIT STRING { RSAPublicKey } }
    if (der[i] === 0x30) {
      var alg = readDerLen(der, i + 1);
      i = alg.next + alg.len;
      if (der[i] !== 0x03) throw new Error('RSA 公钥 BIT STRING 缺失');
      i++;
      var bitLen = readDerLen(der, i);
      i = bitLen.next + 1; // 跳过 unused bits
      if (der[i] !== 0x30) throw new Error('RSA 公钥内部结构异常');
      var inner = readDerLen(der, i + 1);
      i = inner.next;
    }
    if (der[i] !== 0x02) throw new Error('RSA modulus 缺失');
    var nLen = readDerLen(der, i + 1);
    i = nLen.next;
    var n = bytesToBigInt(der.subarray(i, i + nLen.len));
    i += nLen.len;
    if (der[i] !== 0x02) throw new Error('RSA exponent 缺失');
    var eLen = readDerLen(der, i + 1);
    i = eLen.next;
    var e = bytesToBigInt(der.subarray(i, i + eLen.len));
    // 模长按实际数值位宽取（DER 的 INTEGER 可能带 1 字节前导 0）
    var hexLen = n.toString(16).length;
    var k = Math.ceil(hexLen / 2);
    return { n: n, e: e, k: k };
  }

  function rsaEncrypt(data, key) {
    var pub = parseRsaPublicKey(key);
    var msg = toBytes(data);
    var k = pub.k;
    if (msg.length > k - 11) throw new Error('RSA 明文过长');
    var em = new Uint8Array(k);
    em[0] = 0x00;
    em[1] = 0x02;
    var psLen = k - msg.length - 3;
    var rnd = randomBytes(psLen);
    for (var i = 0; i < psLen; i++) em[2 + i] = rnd[i] === 0 ? 1 : rnd[i];
    em[2 + psLen] = 0x00;
    em.set(msg, 3 + psLen);
    var m = bytesToBigInt(em);
    var c = modPow(m, pub.e, pub.n);
    return bigIntToBytes(c, k).buffer;
  }

  // ---------------- randomBytes ----------------
  function randomBytes(size) {
    var n = Math.max(0, size | 0);
    var out = new Uint8Array(n);
    var i = 0;
    if (global.crypto && global.crypto.getRandomValues) {
      while (i < n) {
        var chunk = Math.min(n - i, 65536);
        global.crypto.getRandomValues(out.subarray(i, i + chunk));
        i += chunk;
      }
      return out;
    }
    for (; i < n; i++) out[i] = Math.floor(Math.random() * 256);
    return out;
  }

  // ---------------- buffer ----------------
  var buffer = {
    from: function (data, enc) {
      if (typeof data === 'string') {
        var e = String(enc || 'utf8').toLowerCase();
        if (e === 'base64') return base64ToBytes(data);
        if (e === 'hex') return hexToBytes(data);
        if (e === 'binary' || e === 'latin1') {
          var out = new Uint8Array(data.length);
          for (var i = 0; i < data.length; i++) out[i] = data.charCodeAt(i) & 0xff;
          return out;
        }
        return utf8Bytes(data);
      }
      return toBytes(data);
    },
    bufToString: function (buf, enc) {
      var b = toBytes(buf);
      var e = String(enc || 'utf8').toLowerCase();
      if (e === 'base64') return bytesToBase64(b);
      if (e === 'hex') return bytesToHex(b);
      if (e === 'binary' || e === 'latin1') {
        var s = '';
        for (var i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
        return s;
      }
      return bytesToUtf8(b);
    },
  };

  global.__LX_UTILS__ = {
    crypto: {
      md5: md5,
      sha1: sha1,
      aesEncrypt: aesEncrypt,
      rsaEncrypt: rsaEncrypt,
      randomBytes: randomBytes,
    },
    buffer: buffer,
  };
})(typeof window !== 'undefined' ? window : globalThis);