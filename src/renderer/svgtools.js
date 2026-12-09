'use strict';
/**
 * Turning MathJax's SVG into export-ready SVG.
 *
 * MathJax works in "em" units: its viewBox uses 1000 units per em. For a font size of
 * S pt, 1 viewBox unit = S / 1000 pt. All exports are sized in real points so a 20 pt
 * equation matches 20 pt text in PowerPoint.
 */
(function (global) {
  const NUM = /-?\d*\.?\d+(?:e[-+]?\d+)?/gi;

  function parse(svgText) {
    const doc = new DOMParser().parseFromString(svgText, 'image/svg+xml');
    return doc.documentElement;
  }

  /** Remove MathJax-only attributes/elements so the SVG is small and portable.
   *  keepSource: keep data-latex / data-mml-node (used by the preview's hover links). */
  function clean(svg, keepSource = false) {
    const all = [svg, ...svg.querySelectorAll('*')];
    for (const el of all) {
      for (const a of [...el.attributes]) {
        const n = a.name;
        if (keepSource && (n === 'data-latex' || n === 'data-mml-node')) continue;
        if (n.startsWith('data-') || n === 'role' || n === 'focusable' || n.startsWith('aria-') ||
            n === 'style' || n === 'class' || n === 'xmlns:xlink') {
          el.removeAttribute(n);
        }
      }
    }
    svg.querySelectorAll('title, desc').forEach((n) => n.remove());
  }

  /**
   * Build the standalone SVG.
   * opts: { size (pt), color '#RRGGBB', padding (pt) }
   * returns { svg (string, pt units), widthPt, heightPt, viewBox:[x,y,w,h], inner (string) }
   */
  function build(mjSvgText, opts) {
    const src = parse(mjSvgText);
    if (src.nodeName !== 'svg' || src.querySelector('parsererror')) {
      throw new Error('Could not read the rendered equation');
    }
    bakeWindows(src);
    const tagged = src.cloneNode(true);
    clean(tagged, true);
    clean(src);
    const vb = (src.getAttribute('viewBox') || '0 0 1000 1000').match(NUM).map(Number);
    const unitPt = opts.size / 1000; // pt per viewBox unit
    const pad = opts.padding / unitPt; // padding in viewBox units
    const [x, y, w, h] = [vb[0] - pad, vb[1] - pad, vb[2] + 2 * pad, vb[3] + 2 * pad];
    const widthPt = w * unitPt;
    const heightPt = h * unitPt;

    const innerOf = (node) => new XMLSerializer().serializeToString(node)
      .replace(/^<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '')
      .replace(/currentColor/g, opts.color)                         // MathJax uses currentColor
      .replace(/\sxmlns="http:\/\/www\.w3\.org\/2000\/svg"/g, '');  // repeated on children
    const inner = innerOf(src);

    const f = (v) => +v.toFixed(4);
    const wrap = (content) =>
      `<svg xmlns="http://www.w3.org/2000/svg" version="1.1" ` +
      `width="${f(widthPt)}pt" height="${f(heightPt)}pt" viewBox="${f(x)} ${f(y)} ${f(w)} ${f(h)}">` +
      `${content}</svg>\n`;
    const svg = `<?xml version="1.0" encoding="UTF-8"?>\n` + wrap(inner);
    // preview copy keeps the LaTeX source of each part, for the hover links
    const previewSvg = wrap(innerOf(tagged));
    return { svg, previewSvg, widthPt, heightPt, viewBox: [x, y, w, h], inner };
  }

  /** Rasterise an SVG string to a PNG Blob at `dpi` (transparent background). */
  async function toPng(svgText, widthPt, heightPt, dpi) {
    const scale = dpi / 72;
    const wpx = Math.max(1, Math.round(widthPt * scale));
    const hpx = Math.max(1, Math.round(heightPt * scale));
    const url = URL.createObjectURL(new Blob([svgText], { type: 'image/svg+xml' }));
    try {
      const img = new Image();
      img.decoding = 'sync';
      await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = url; });
      const c = document.createElement('canvas');
      c.width = wpx; c.height = hpx;
      const ctx = c.getContext('2d');
      ctx.drawImage(img, 0, 0, wpx, hpx);
      return await new Promise((res) => c.toBlob(res, 'image/png'));
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  // ------------------------------------------------------------------ vector outlines
  // Flattens the SVG into plain shapes in points (origin top-left), for drawing it into an
  // EMF on Windows. Every transform is applied; quadratic curves become cubic ones.

  const TOKENS = /[MmLlHhVvCcSsQqTtZzAa]|-?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/g;

  /** SVG path data → subpaths of ['M'|'L'|'C', ...points] in the path's own coordinates. */
  function parsePath(d) {
    const t = d.match(TOKENS) || [];
    const subs = [];
    let cur = null, i = 0, cmd = null, x = 0, y = 0, sx = 0, sy = 0, lc = null, lq = null;
    const num = () => parseFloat(t[i++]);
    const add = (seg) => { if (!cur) { cur = { closed: false, segs: [['M', x, y]] }; subs.push(cur); } cur.segs.push(seg); };
    while (i < t.length) {
      if (/[A-Za-z]/.test(t[i])) cmd = t[i++];
      if (!cmd) { i++; continue; }
      const rel = cmd === cmd.toLowerCase(), C = cmd.toUpperCase();
      const ox = rel ? x : 0, oy = rel ? y : 0;
      if (C === 'Z') {
        if (cur) cur.closed = true;
        x = sx; y = sy; cur = null; lc = lq = null; cmd = null; continue;
      }
      if (C === 'M') {
        x = ox + num(); y = oy + num(); sx = x; sy = y;
        cur = { closed: false, segs: [['M', x, y]] }; subs.push(cur);
        cmd = rel ? 'l' : 'L'; lc = lq = null;
      } else if (C === 'L') { x = ox + num(); y = oy + num(); add(['L', x, y]); lc = lq = null; }
      else if (C === 'H') { x = ox + num(); add(['L', x, y]); lc = lq = null; }
      else if (C === 'V') { y = oy + num(); add(['L', x, y]); lc = lq = null; }
      else if (C === 'C' || C === 'S') {
        let x1, y1;
        if (C === 'C') { x1 = ox + num(); y1 = oy + num(); }
        else if (lc) { x1 = 2 * x - lc[0]; y1 = 2 * y - lc[1]; } else { x1 = x; y1 = y; }
        const x2 = ox + num(), y2 = oy + num(), ex = ox + num(), ey = oy + num();
        add(['C', x1, y1, x2, y2, ex, ey]); lc = [x2, y2]; lq = null; x = ex; y = ey;
      } else if (C === 'Q' || C === 'T') {
        let qx, qy;
        if (C === 'Q') { qx = ox + num(); qy = oy + num(); }
        else if (lq) { qx = 2 * x - lq[0]; qy = 2 * y - lq[1]; } else { qx = x; qy = y; }
        const ex = ox + num(), ey = oy + num();
        add(['C', x + 2 / 3 * (qx - x), y + 2 / 3 * (qy - y), ex + 2 / 3 * (qx - ex), ey + 2 / 3 * (qy - ey), ex, ey]);
        lq = [qx, qy]; lc = null; x = ex; y = ey;
      } else if (C === 'A') { // not produced by MathJax glyphs: straight line to the end point
        i += 5; x = ox + num(); y = oy + num(); add(['L', x, y]); lc = lq = null;
      } else { i++; }
    }
    return subs;
  }

  function ellipseSubpath(cx, cy, rx, ry) {
    const k = 0.5522847498;
    return { closed: true, segs: [['M', cx + rx, cy],
      ['C', cx + rx, cy + k * ry, cx + k * rx, cy + ry, cx, cy + ry],
      ['C', cx - k * rx, cy + ry, cx - rx, cy + k * ry, cx - rx, cy],
      ['C', cx - rx, cy - k * ry, cx - k * rx, cy - ry, cx, cy - ry],
      ['C', cx + k * rx, cy - ry, cx + rx, cy - k * ry, cx + rx, cy]] };
  }

  // ---- baking nested <svg> windows into plain geometry
  // MathJax draws stretchy pieces (the bar of \overline, arrow shafts, brace middles) as a
  // glyph drawn longer than needed inside a nested <svg> that crops it. Browsers and
  // PowerPoint apply the crop, Affinity's SVG import ignores it (the bar then sticks out
  // with the glyph's rounded tips). Cropping the geometry ourselves makes every app agree.

  /** An SVG transform attribute → DOMMatrix. */
  function svgMatrix(t) {
    let m = new DOMMatrix();
    for (const [, fn, args] of (t || '').matchAll(/(\w+)\s*\(([^)]*)\)/g)) {
      const a = args.split(/[\s,]+/).filter(Boolean).map(Number);
      if (fn === 'translate') m = m.translate(a[0], a[1] || 0);
      else if (fn === 'scale') m = m.scale(a[0], a.length > 1 ? a[1] : a[0]);
      else if (fn === 'matrix' && a.length === 6) m = m.multiply(new DOMMatrix(a));
      else if (fn === 'rotate') m = m.translate(a[1] || 0, a[2] || 0).rotate(a[0]).translate(-(a[1] || 0), -(a[2] || 0));
    }
    return m;
  }

  function subpathsOf(el) {
    const n = (a) => parseFloat(el.getAttribute(a)) || 0;
    if (el.localName === 'path') return parsePath(el.getAttribute('d') || '');
    const [x, y, w, h] = [n('x'), n('y'), n('width'), n('height')];
    return [{ closed: true, segs: [['M', x, y], ['L', x + w, y], ['L', x + w, y + h], ['L', x, y + h]] }];
  }

  function pathData(subs) {
    const f = (v) => +v.toFixed(2);
    return subs.map((sp) => sp.segs.map((g) => g[0] + g.slice(1).map(f).join(' ')).join('') + (sp.closed ? 'Z' : '')).join('');
  }

  function bakeWindows(root) {
    const NS = 'http://www.w3.org/2000/svg';
    // innermost first, so an outer window also crops what an inner one produced
    for (const s of [...root.querySelectorAll('svg')].reverse()) {
      const num = (a) => parseFloat(s.getAttribute(a)) || 0;
      const w = num('width'), h = num('height');
      const vbA = s.getAttribute('viewBox');
      const vb = vbA ? vbA.match(NUM).map(Number) : [0, 0, w, h];
      const g = s.ownerDocument.createElementNS(NS, 'g');
      for (const a of s.attributes) if (a.name.startsWith('data-')) g.setAttribute(a.name, a.value);
      if (!(vb[2] > 0 && vb[3] > 0 && w > 0 && h > 0)) { s.replaceWith(g); continue; }
      const f = (v) => +v.toFixed(4);
      g.setAttribute('transform', `translate(${f(num('x'))},${f(num('y'))}) ` +
        `scale(${f(w / vb[2])},${f(h / vb[3])}) translate(${f(-vb[0])},${f(-vb[1])})`);
      const win = { x0: vb[0], y0: vb[1], x1: vb[0] + vb[2], y1: vb[1] + vb[3] };
      for (const el of s.querySelectorAll('path, rect')) {
        // the element's transform up to the window's own coordinates
        let m = new DOMMatrix();
        for (let a = el; a && a !== s; a = a.parentElement) m = svgMatrix(a.getAttribute('transform')).multiply(m);
        const subs = subpathsOf(el);
        for (const sp of subs) {
          sp.segs = sp.segs.map((seg) => {
            const out = [seg[0]];
            for (let j = 1; j < seg.length; j += 2) { const p = new DOMPoint(seg[j], seg[j + 1]).matrixTransform(m); out.push(p.x, p.y); }
            return out;
          });
        }
        const kept = clipSubpaths(subs, win);
        if (!kept.length) continue;
        const p = s.ownerDocument.createElementNS(NS, 'path');
        for (const a of el.attributes) if (!['d', 'transform', 'x', 'y', 'width', 'height'].includes(a.name)) p.setAttribute(a.name, a.value);
        p.setAttribute('d', pathData(kept));
        g.appendChild(p);
      }
      s.replaceWith(g);
    }
  }

  /** Points of a subpath, with cubic curves subdivided finely (for clipping). */
  function flatten(sp) {
    const pts = [];
    let x = 0, y = 0;
    for (const g of sp.segs) {
      if (g[0] === 'M' || g[0] === 'L') { x = g[1]; y = g[2]; pts.push([x, y]); continue; }
      const [, x1, y1, x2, y2, x3, y3] = g;
      for (let i = 1; i <= 24; i++) {
        const t = i / 24, u = 1 - t;
        pts.push([u * u * u * x + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3,
                  u * u * u * y + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3]);
      }
      x = x3; y = y3;
    }
    return pts;
  }

  /** Clip filled subpaths to a rectangle (Sutherland–Hodgman). Subpaths fully inside keep their curves. */
  function clipSubpaths(subs, r) {
    const out = [];
    const inside = (p, e) => (e === 0 ? p[0] >= r.x0 : e === 1 ? p[0] <= r.x1 : e === 2 ? p[1] >= r.y0 : p[1] <= r.y1);
    const cross = (a, b, e) => {
      const t = e < 2 ? ((e === 0 ? r.x0 : r.x1) - a[0]) / (b[0] - a[0]) : ((e === 2 ? r.y0 : r.y1) - a[1]) / (b[1] - a[1]);
      return [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
    };
    for (const sp of subs) {
      let pts = flatten(sp);
      if (pts.every((p) => [0, 1, 2, 3].every((e) => inside(p, e)))) { out.push(sp); continue; }
      for (let e = 0; e < 4 && pts.length; e++) {
        const res = [];
        for (let i = 0; i < pts.length; i++) {
          const cur = pts[i], prev = pts[(i + pts.length - 1) % pts.length];
          if (inside(cur, e)) { if (!inside(prev, e)) res.push(cross(prev, cur, e)); res.push(cur); }
          else if (inside(prev, e)) res.push(cross(prev, cur, e));
        }
        pts = res;
      }
      if (pts.length >= 3) out.push({ closed: true, segs: pts.map((p, i) => [i ? 'L' : 'M', p[0], p[1]]) });
    }
    return out;
  }

  function rgb(css) {
    const m = (css || '').match(/rgba?\(\s*([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)(?:[ ,/]+([\d.]+))?/);
    if (!m || (m[4] !== undefined && +m[4] === 0)) return null;
    return [+m[1], +m[2], +m[3]].map((v) => Math.round(v));
  }

  /**
   * svgText (from build) → { widthPt, heightPt, shapes: [{ fill:[r,g,b]|null, stroke:[r,g,b]|null,
   *   strokeWidth (pt), subpaths: [{ closed, segs: [['M',x,y] | ['L',x,y] | ['C',x1,y1,x2,y2,x,y]] }] }] }
   * Coordinates are in points from the top-left corner.
   */
  function toShapes(svgText, widthPt, heightPt) {
    const host = document.createElement('div');
    // off-screen and transparent (not visibility:hidden, which every element would inherit)
    host.style.cssText = 'position:fixed;left:-100000px;top:0;opacity:0;pointer-events:none';
    host.innerHTML = svgText.replace(/^<\?xml[^>]*>\s*/, '');
    document.body.appendChild(host);
    try {
      const root = host.querySelector('svg');
      const vb = root.viewBox.baseVal;
      root.setAttribute('width', vb.width); // 1 CSS px = 1 viewBox unit
      root.setAttribute('height', vb.height);
      const k = widthPt / vb.width;        // viewBox units → pt
      // screen → position inside the outer svg: inverse of the root's screen transform gives
      // viewBox units; subtracting the viewBox origin makes (0,0) the top-left corner
      const rootCTM = root.getScreenCTM();
      const rootScreen = rootCTM ? new DOMMatrix([1, 0, 0, 1, -vb.x, -vb.y])
        .multiply(new DOMMatrix([rootCTM.a, rootCTM.b, rootCTM.c, rootCTM.d, rootCTM.e, rootCTM.f]).inverse()) : null;
      const shapes = [];
      for (const el of root.querySelectorAll('path, rect, line, ellipse, circle, polygon, polyline')) {
        const cs = getComputedStyle(el);
        if (cs.display === 'none') continue;
        const fill = rgb(cs.fill);
        let stroke = rgb(cs.stroke);
        // transform to the OUTER svg (getCTM stops at nested <svg>s, e.g. \overline's bar)
        const sm = el.getScreenCTM(), rm = rootScreen;
        if (!sm || !rm) continue;
        const m = rm.multiply(sm);
        const sw = parseFloat(cs.strokeWidth) || 0;
        if (sw <= 0) stroke = null;
        if (!fill && !stroke) continue;
        let subs;
        const tag = el.tagName.toLowerCase();
        const n = (a) => parseFloat(el.getAttribute(a)) || 0;
        if (tag === 'path') subs = parsePath(el.getAttribute('d') || '');
        else if (tag === 'rect') {
          const [x, y, w, h] = [n('x'), n('y'), n('width'), n('height')];
          subs = [{ closed: true, segs: [['M', x, y], ['L', x + w, y], ['L', x + w, y + h], ['L', x, y + h]] }];
        } else if (tag === 'line') subs = [{ closed: false, segs: [['M', n('x1'), n('y1')], ['L', n('x2'), n('y2')]] }];
        else if (tag === 'ellipse') subs = [ellipseSubpath(n('cx'), n('cy'), n('rx'), n('ry'))];
        else if (tag === 'circle') subs = [ellipseSubpath(n('cx'), n('cy'), n('r'), n('r'))];
        else {
          const pts = (el.getAttribute('points') || '').trim().split(/[\s,]+/).map(Number);
          const segs = [];
          for (let j = 0; j + 1 < pts.length; j += 2) segs.push([j ? 'L' : 'M', pts[j], pts[j + 1]]);
          subs = [{ closed: tag === 'polygon', segs }];
        }
        // apply the element's full transform, then convert to points
        const P = (x, y) => { const p = new DOMPoint(x, y).matrixTransform(m); return [p.x * k, p.y * k]; };
        for (const s of subs) {
          s.segs = s.segs.map((g) => {
            const out = [g[0]];
            for (let j = 1; j < g.length; j += 2) out.push(...P(g[j], g[j + 1]));
            return out;
          });
        }
        const scale = Math.sqrt(Math.abs(m.a * m.d - m.b * m.c)) * k;
        shapes.push({ fill: tag === 'line' ? null : fill, stroke, strokeWidth: sw * scale, subpaths: subs });
      }
      return { widthPt, heightPt, shapes };
    } finally {
      host.remove();
    }
  }

  global.SvgTools = { build, toPng, toShapes };
})(window);
