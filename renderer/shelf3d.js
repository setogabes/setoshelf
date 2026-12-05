/* (fork) EXPERIMENTAL 3D shelf, for the consoles that have a case model below (PS1, PS2, Wii, PSP, SNES, N64, GBA, Switch, Switch 2, PS3).
   Instead of the flat CSS rectangles that fake a box, one shared WebGL canvas draws the console's 3D case model for every case on
   the shelf. The page's own cases stay in place, invisible, so clicks, drag and drop and the keyboard work as before: app.js tells
   this module where each case sits (the same x, z and angle it gives the CSS case) and this module moves a model there.
   Everything here is wrapped so that any failure drops back to the normal shelf. Switch: Settings → ui.shelf3d.

   Only the outside of each closed case is built, with the art as separate planes (front, back, spine, and a second spine for
   the boxes that have one on each side), so a game's art can be swapped without touching the model. The models of the N64, GBA,
   Switch and PS3 come without normals or UV maps, so those are made here (see creased() and quad()). */
window.Shelf3D = (() => {
  const T = () => window.BS3D && window.BS3D.THREE;
  // build: how the model is turned into a template (see the builders below)
  const MODELS = {
    ps2: { file: 'models/shelf3d-ps2.glb', build: 'dvd' }, // (fork) the closed black DVD case; the old open-flat keep case (models/case-ps2.glb) is the Inspect's
    wii: { file: 'models/shelf3d-wii.glb', build: 'dvd' }, // (fork) the closed white DVD case
    psx: { file: 'models/shelf3d-ps1.glb', build: 'jewel' }, // (fork) the CD jewel case (the shelf's id for the PS1 is psx)
    psp: { file: 'models/shelf3d-psp.glb', build: 'umd' }, // (fork) the clear UMD case
    snes: { file: 'models/shelf3d-snes.glb', build: 'box' }, // (fork) the SNES carton, a box like the N64's and the GBA's
    n64: { file: 'models/shelf3d-n64.glb', build: 'box' }, // (rotZ: 90 in a model's config would turn it a quarter; this one already lies down)
    gba: { file: 'models/shelf3d-gba.glb', build: 'box' },
    sw: { file: 'models/shelf3d-switch.glb', build: 'switch', hazeScale: .5 }, // hazeScale: how much of the model's milky front / rear face to keep over the art
    sw2: { file: 'models/shelf3d-switch2.glb', build: 'switch', solidColor: 0xe70012 }, // (fork) the red Switch 2 case; its red front and rear plates are fainter over the art than the Switch's white ones
    ps3: { file: 'models/shelf3d-ps3.glb', build: 'ps3', shellOpacity: .45 } // shellOpacity: how opaque the case's white is (the model's own is .67)
  };
  const PERSP = 1800, ORIGIN_Y = .42, GAP = 3; // the same perspective and vanishing point as #scene in style.css; the floor gap of the reflection
  let renderer = null, scene = null, camera = null, canvas = null, host = null, ro = null;
  let failed = false, on = false, sysId = null, tpl = null, hooks = {};
  let raf = 0, last = 0, dirty = true, W = 0, H = 0, BH = 300;
  const items = new Map(), tex = new Map(), tpls = new Map(), loading = new Map();

  const supports = id => !!MODELS[id] && !!T() && !!window.BS3D.GLTFLoader && !!window.BS3D.RoomEnvironment && !failed;

  function ensure() {
    if (renderer) return true;
    if (failed) return false;
    const THREE = T(); if (!THREE) return false;
    try {
      canvas = document.createElement('canvas'); canvas.className = 's3d-gl';
      renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: 'high-performance' });
      renderer.outputColorSpace = THREE.SRGBColorSpace; renderer.toneMapping = THREE.NeutralToneMapping; renderer.toneMappingExposure = 1;
      scene = new THREE.Scene();
      const pm = new THREE.PMREMGenerator(renderer);
      scene.environment = pm.fromScene(new window.BS3D.RoomEnvironment(), .04).texture; pm.dispose(); scene.environmentIntensity = .45;
      camera = new THREE.PerspectiveCamera(30, 1, 100, 6000); camera.position.set(0, 0, PERSP);
      const key = new THREE.DirectionalLight(0xffffff, 1.55); key.position.set(2, 3, 4); scene.add(key);
      const rim = new THREE.DirectionalLight(0xb9c6ff, .55); rim.position.set(-3, 1, -2); scene.add(rim);
      const fill = new THREE.DirectionalLight(0xfff3ea, .6); fill.position.set(-2, -1, 3); scene.add(fill);
      return true;
    } catch (e) {
      console.warn('3D shelf: no WebGL', e); failed = true;
      try { renderer && renderer.dispose(); } catch {}
      renderer = null; canvas = null; return false;
    }
  }

  // the camera that makes one world unit one CSS pixel at the track's origin, with the vanishing point where #scene has it (42% down)
  function resize() {
    if (!renderer || !host) return;
    const w = host.clientWidth, h = host.clientHeight; if (!w || !h) return;
    W = w; H = h;
    renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 1.75)); renderer.setSize(w, h, false);
    const y0 = ORIGIN_Y * h, F = 2 * Math.max(y0, h - y0);
    camera.fov = 2 * Math.atan((F / 2) / PERSP) * 180 / Math.PI; camera.aspect = w / F;
    camera.setViewOffset(w, F, 0, F / 2 - y0, w, h);
    camera.updateProjectionMatrix();
    dirty = true; kick();
  }

  // ---------- geometry helpers ----------
  // one geometry out of several, each moved by its own matrix (or none); keeps position, normal and, when every one has them, uv
  function mergeGeos(THREE, list) {
    let nv = 0, ni = 0; const hasUv = list.every(o => o.g.attributes.uv);
    list.forEach(o => { const g = o.g; nv += g.attributes.position.count; ni += g.index ? g.index.count : g.attributes.position.count; });
    const pos = new Float32Array(nv * 3), nor = new Float32Array(nv * 3), uv = hasUv ? new Float32Array(nv * 2) : null, idx = new Uint32Array(ni);
    let vo = 0, io = 0; const v = new THREE.Vector3(), n = new THREE.Vector3(), nm = new THREE.Matrix3();
    list.forEach(o => {
      const g = o.g, p = g.attributes.position, nn = g.attributes.normal; if (o.m) nm.getNormalMatrix(o.m);
      for (let i = 0; i < p.count; i++) {
        v.fromBufferAttribute(p, i); if (o.m) v.applyMatrix4(o.m); pos.set([v.x, v.y, v.z], (vo + i) * 3);
        if (nn) { n.fromBufferAttribute(nn, i); if (o.m) n.applyMatrix3(nm); n.normalize(); nor.set([n.x, n.y, n.z], (vo + i) * 3); }
        if (hasUv) uv.set([g.attributes.uv.getX(i), g.attributes.uv.getY(i)], (vo + i) * 2);
      }
      if (g.index) for (let i = 0; i < g.index.count; i++) idx[io + i] = g.index.getX(i) + vo;
      else for (let i = 0; i < p.count; i++) idx[io + i] = vo + i;
      vo += p.count; io += g.index ? g.index.count : p.count;
    });
    const out = new THREE.BufferGeometry();
    out.setAttribute('position', new THREE.BufferAttribute(pos, 3)); out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    if (hasUv) out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    out.setIndex(new THREE.BufferAttribute(idx, 1));
    return out;
  }
  // a flat rectangle seen from outside: bottom-left, bottom-right, top-right, top-left; u runs left to right, v bottom to top
  function quad(THREE, bl, br, tr, tl) {
    const a = new THREE.Vector3(...bl), b = new THREE.Vector3(...br), c = new THREE.Vector3(...tr), d = new THREE.Vector3(...tl);
    const n = new THREE.Vector3().crossVectors(b.clone().sub(a), d.clone().sub(a)).normalize(); // right × up = towards the viewer
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([...a.toArray(), ...b.toArray(), ...c.toArray(), ...d.toArray()]), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array([n.x, n.y, n.z, n.x, n.y, n.z, n.x, n.y, n.z, n.x, n.y, n.z]), 3));
    g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), 2));
    g.setIndex([0, 1, 2, 0, 2, 3]); return g;
  }
  // a box of the given size around (cx, cy, cz), its six faces flat-shaded
  function boxGeo(THREE, cx, cy, cz, w, h, d) {
    const x0 = cx - w / 2, x1 = cx + w / 2, y0 = cy - h / 2, y1 = cy + h / 2, z0 = cz - d / 2, z1 = cz + d / 2, q = (...a) => ({ g: quad(THREE, ...a), m: null });
    return mergeGeos(THREE, [
      q([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]), q([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]),
      q([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]), q([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]),
      q([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0]), q([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1])
    ]);
  }
  // normals for a model that came without: smooth across gentle bends, hard at creases (angle in degrees); keeps the uv
  function creased(THREE, geo, angle) {
    const g = geo.index ? geo.toNonIndexed() : geo.clone(), p = g.attributes.position, n = p.count, cosA = Math.cos((angle || 35) * Math.PI / 180);
    const fn = new Float32Array(n * 3), a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), e = new THREE.Vector3();
    for (let i = 0; i < n; i += 3) {
      a.fromBufferAttribute(p, i); b.fromBufferAttribute(p, i + 1); c.fromBufferAttribute(p, i + 2);
      e.crossVectors(b.sub(a), c.sub(a)); const l = e.length(); if (l > 0) e.divideScalar(l); else e.set(0, 0, 1);
      for (let k = 0; k < 3; k++) fn.set([e.x, e.y, e.z], (i + k) * 3);
    }
    const at = new Map(), key = i => Math.round(p.getX(i) * 1e5) + ',' + Math.round(p.getY(i) * 1e5) + ',' + Math.round(p.getZ(i) * 1e5);
    for (let i = 0; i < n; i++) { const k = key(i); (at.get(k) || at.set(k, []).get(k)).push(i); }
    const out = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const fx = fn[i * 3], fy = fn[i * 3 + 1], fz = fn[i * 3 + 2]; let sx = 0, sy = 0, sz = 0;
      at.get(key(i)).forEach(j => { const dx = fn[j * 3], dy = fn[j * 3 + 1], dz = fn[j * 3 + 2]; if (fx * dx + fy * dy + fz * dz >= cosA) { sx += dx; sy += dy; sz += dz; } });
      const l = Math.hypot(sx, sy, sz) || 1; out[i * 3] = sx / l; out[i * 3 + 1] = sy / l; out[i * 3 + 2] = sz / l;
    }
    g.setAttribute('normal', new THREE.BufferAttribute(out, 3)); return g;
  }
  // models made by hand can have their triangles wound inside out: if most normals point at the model's centre, turn normals and winding round
  function outward(THREE, g, centre) {
    const p = g.attributes.position, nn = g.attributes.normal; let sum = 0;
    for (let i = 0; i < p.count; i++) sum += (p.getX(i) - centre.x) * nn.getX(i) + (p.getY(i) - centre.y) * nn.getY(i) + (p.getZ(i) - centre.z) * nn.getZ(i);
    if (sum >= 0) return g;
    for (let i = 0; i < nn.count; i++) nn.setXYZ(i, -nn.getX(i), -nn.getY(i), -nn.getZ(i));
    const idx = g.index;
    if (idx) { for (let i = 0; i < idx.count; i += 3) { const t = idx.getX(i + 1); idx.setX(i + 1, idx.getX(i + 2)); idx.setX(i + 2, t); } return g; }
    Object.values(g.attributes).forEach(at => { const sz = at.itemSize; for (let i = 0; i + 2 < at.count; i += 3) for (let k = 0; k < sz; k++) { const a1 = at.getComponent(i + 1, k), a2 = at.getComponent(i + 2, k); at.setComponent(i + 1, k, a2); at.setComponent(i + 2, k, a1); } });
    return g;
  }
  const worldGeo = (THREE, mesh) => { const g = mesh.geometry.clone(); g.applyMatrix4(mesh.matrixWorld); return g; };
  const meshesOf = root => { const a = []; root.traverse(o => { if (o.isMesh) a.push(o); }); return a; };
  const nameOf = o => String(o.name || '').replace(/_/g, ' ').toLowerCase();

  // ---------- the template builders: each returns { parts, front, back, spine, spine2 } in the model's own units ----------
  // part: { geo, color, opacity, order (painter's order inside one case), decal (a textured mark), mat (its own material) }
  function buildDVD(THREE, root) {
    // (fork) The closed DVD / Blu-ray style case of the PS2 and the Wii: a front half, a rear half and a hinge strip down the left, all blank
    // (no normals, no uv: made here). The sleeve is one sheet folded round the case, so its three panels meet in the corners: the front and
    // the back reach out to the spine's plane and the spine reaches out to theirs (nothing of the case shows between them).
    // The sleeve leaves the same 3 mm border (m) above, below and on the side opposite the spine; the spine has it above and below.
    root.updateMatrixWorld(true);
    const all = meshesOf(root); if (all.length < 3) throw new Error('the case model is missing parts');
    const bb = new THREE.Box3().setFromObject(root), centre = bb.getCenter(new THREE.Vector3());
    const front = all.find(m => /front/.test(nameOf(m))) || all[0];
    const shell = mergeGeos(THREE, all.map(m => ({ g: outward(THREE, creased(THREE, worldGeo(THREE, m), 35), centre), m: null })));
    const color = front.material && front.material.color ? front.material.color.clone() : new THREE.Color(0x222222);
    const e = .0003, m = .003, xs = bb.min.x - e, xr = bb.max.x - m, y0 = bb.min.y + m, y1 = bb.max.y - m, zf = bb.max.z + e, zb = bb.min.z - e;
    return {
      parts: [{ geo: shell, color, opacity: 1, order: 0 }],
      front: quad(THREE, [xs, y0, zf], [xr, y0, zf], [xr, y1, zf], [xs, y1, zf]),
      back: quad(THREE, [xr, y0, zb], [xs, y0, zb], [xs, y1, zb], [xr, y1, zb]),
      spine: quad(THREE, [xs, y0, zb], [xs, y0, zf], [xs, y1, zf], [xs, y1, zb]), spine2: null
    };
  }
  function buildUMD(THREE, root) {
    // (fork) The PSP's clear UMD case (the model is in millimetres). Kept: the rounded frame, the clear front and rear windows, the smoked
    // spine strip and hinge, the latches. Left out: everything inside (corner reinforcements, booklet guides and tabs, the UMD's holder, clips
    // and rings, the tray backing), which sits behind the cover and the back card. The sleeve is one sheet folded round the strip: the front
    // cover and the back card sit just inside the windows, behind the clear plastic, and reach out to the spine's plane; the spine is
    // printed on the strip's outer face and reaches out to theirs, so the three panels meet in the corners.
    const skip = n => /corner reinforcement|booklet|umd|inner tray/.test(n);
    root.updateMatrixWorld(true);
    const parts = translucentParts(THREE, root, n => !skip(n), {});
    const named = meshesOf(root), find = re => named.find(m => re.test(nameOf(m))), fwin = find(/front clear window/), rwin = find(/rear clear window/), strip = find(/spine strip/);
    if (!fwin || !rwin || !strip) throw new Error('the PSP case model is missing parts');
    const fb = new THREE.Box3().setFromObject(fwin), rb = new THREE.Box3().setFromObject(rwin), sb = new THREE.Box3().setFromObject(strip);
    const y0 = fb.min.y + 1, y1 = fb.max.y - 1; // a millimetre in from the windows' top and bottom
    const sx = sb.min.x - .05, zf = sb.max.z + .05, zb = -zf, xr = fb.max.x, bx1 = rb.max.x; // the fold's corners: x = sx, z = zf and zb
    return {
      parts,
      front: quad(THREE, [sx, y0, zf], [xr, y0, zf], [xr, y1, zf], [sx, y1, zf]),
      back: quad(THREE, [bx1, y0, zb], [sx, y0, zb], [sx, y1, zb], [bx1, y1, zb]),
      spine: quad(THREE, [sx, y0, zb], [sx, y0, zf], [sx, y1, zf], [sx, y1, zb]), spine2: null
    };
  }
  function buildJewel(THREE, root) {
    // (fork) The PS1 jewel case, treated as a plain box: the front art covers the whole front face edge to edge (the CD's own spine
    // is part of the cover image), the back art the whole back, the spine art the whole left side, all on the OUTSIDE of the model.
    // Then a thin silver frame is laid round the edge of the front and of the back, to finish it off. The model's clear lid, rims,
    // hinge and tray stay underneath and show only at the case's edges.
    const skip = n => /hub|finger|guide|outline|groove|tray base|inner clear/.test(n);
    root.updateMatrixWorld(true);
    const parts = translucentParts(THREE, root, n => !skip(n), {});
    parts.forEach(p => { p.translucent = p.opacity < .999; }); // (the black strip is solid: no see-through material for it)
    const named = meshesOf(root), lid = named.find(m => /front lid/.test(nameOf(m))), rear = named.find(m => /rear shell/.test(nameOf(m)));
    if (!lid || !rear) throw new Error('the PS1 case model is missing parts');
    const rims = named.filter(o => /outer rim/.test(nameOf(o))), ob = new THREE.Box3(); rims.forEach(o => ob.union(new THREE.Box3().setFromObject(o)));
    if (ob.isEmpty()) throw new Error('the PS1 case model has no rims');
    const lb = new THREE.Box3().setFromObject(lid), rb = new THREE.Box3().setFromObject(rear);
    const x0 = ob.min.x, x1 = ob.max.x, y0 = ob.min.y, y1 = ob.max.y, zf = lb.max.z + .0003, zb = rb.min.z - .0003, sx = x0 - .0003;
    // the silver frame: four thin strips round the edge of each face (fw: its width, 0.6 mm on the model); the spine gets the top and the bottom strip too
    const fw = .0006, zf2 = zf + .0003, zb2 = zb - .0003, list = [];
    const strip = (xa, xb, ya, yb, z, front) => list.push({ g: front ? quad(THREE, [xa, ya, z], [xb, ya, z], [xb, yb, z], [xa, yb, z]) : quad(THREE, [xb, ya, z], [xa, ya, z], [xa, yb, z], [xb, yb, z]), m: null });
    [[zf2, true], [zb2, false]].forEach(([z, front]) => {
      strip(x0, x1, y0, y0 + fw, z, front); strip(x0, x1, y1 - fw, y1, z, front);
      strip(x0, x0 + fw, y0 + fw, y1 - fw, z, front); strip(x1 - fw, x1, y0 + fw, y1 - fw, z, front);
    });
    const sx2 = sx - .0003; // the spine: a strip along its top and along its bottom, from the back to the front
    [[y0, y0 + fw], [y1 - fw, y1]].forEach(([ya, yb]) => list.push({ g: quad(THREE, [sx2, ya, zb], [sx2, ya, zf], [sx2, yb, zf], [sx2, yb, zb]), m: null }));
    // (fork) The side opposite the spine: a SOLID dark grey panel (no see-through) laid over the clear rim, with the same thin silver
    // frame round its four edges (top, bottom, front and back). It faces +x, so its quads run front to back (the spine's run back to front).
    const xs2 = x1 + .0003, xs3 = xs2 + .0003; // the panel, and the silver frame just proud of it
    const side = (za, zc, ya, yb) => list.push({ g: quad(THREE, [xs3, ya, za], [xs3, ya, zc], [xs3, yb, zc], [xs3, yb, za]), m: null });
    side(zf, zb, y0, y0 + fw); side(zf, zb, y1 - fw, y1); // the bottom and the top edge
    side(zf, zf - fw, y0 + fw, y1 - fw); side(zb + fw, zb, y0 + fw, y1 - fw); // the front and the back edge
    const silver = new THREE.MeshStandardMaterial({ color: 0xe6e9ef, metalness: .3, roughness: .22, emissive: 0x8d929c, emissiveIntensity: .35 });
    parts.push({ geo: mergeGeos(THREE, list), color: silver.color.clone(), opacity: 1, order: 98, decal: true, mat: silver });
    // the dark grey panel itself: solid (translucent: false), and it does not count towards the case's size (noSize)
    parts.push({ geo: quad(THREE, [xs2, y0, zf], [xs2, y0, zb], [xs2, y1, zb], [xs2, y1, zf]), color: new THREE.Color(0x33353a), opacity: 1, order: 0, translucent: false, noSize: true });
    return {
      parts,
      front: quad(THREE, [x0, y0, zf], [x1, y0, zf], [x1, y1, zf], [x0, y1, zf]),
      back: quad(THREE, [x1, y0, zb], [x0, y0, zb], [x0, y1, zb], [x1, y1, zb]),
      spine: quad(THREE, [sx, y0, zb], [sx, y0, zf], [sx, y1, zf], [sx, y1, zb]), spine2: null, artOutside: true
    };
  }
  // the six-sided cardboard boxes (SNES, N64, GBA): the model only gives the size and the cardboard colour; the box and its art planes are made here
  function buildBox(THREE, root, cfg) {
    root.rotation.z = (cfg.rotZ || 0) * Math.PI / 180; root.updateMatrixWorld(true);
    const all = meshesOf(root); if (!all.length) throw new Error('empty box model');
    const bb = new THREE.Box3().setFromObject(root), sz = bb.getSize(new THREE.Vector3()), c = bb.getCenter(new THREE.Vector3());
    let big = all[0], bv = -1;
    all.forEach(m => { const s = new THREE.Box3().setFromObject(m).getSize(new THREE.Vector3()), v = s.x * s.y * s.z; if (v > bv) { bv = v; big = m; } });
    const color = big.material && big.material.color ? big.material.color.clone() : new THREE.Color(0xb59d78), e = sz.y * .0012;
    const body = boxGeo(THREE, c.x, c.y, c.z, sz.x, sz.y, sz.z), x0 = c.x - sz.x / 2, x1 = c.x + sz.x / 2, y0 = c.y - sz.y / 2, y1 = c.y + sz.y / 2, z0 = c.z - sz.z / 2, z1 = c.z + sz.z / 2;
    return {
      parts: [{ geo: body, color, opacity: 1, order: 0 }],
      front: quad(THREE, [x0, y0, z1 + e], [x1, y0, z1 + e], [x1, y1, z1 + e], [x0, y1, z1 + e]),
      back: quad(THREE, [x1, y0, z0 - e], [x0, y0, z0 - e], [x0, y1, z0 - e], [x1, y1, z0 - e]),
      spine: quad(THREE, [x0 - e, y0, z0], [x0 - e, y0, z1], [x0 - e, y1, z1], [x0 - e, y1, z0]),
      spine2: quad(THREE, [x1 + e, y0, z1], [x1 + e, y0, z0], [x1 + e, y1, z0], [x1 + e, y1, z1])
    };
  }
  // translucent parts of a keep case: normals made, turned outward, then one geometry per material (fewer draw calls)
  function translucentParts(THREE, root, pick, opts) {
    root.updateMatrixWorld(true);
    const all = meshesOf(root), bb = new THREE.Box3().setFromObject(root), centre = bb.getCenter(new THREE.Vector3()), groups = new Map();
    all.filter(m => pick(nameOf(m), m)).forEach(m => {
      const mat = m.material, g = outward(THREE, creased(THREE, worldGeo(THREE, m), 35), centre), id = mat.uuid;
      if (nameOf(m).includes('logo')) { groups.set('logo-' + id, { mat, list: [{ g, m: null }], decal: true, z: 99 }); return; }
      if (!groups.has(id)) groups.set(id, { mat, list: [], decal: false, z: 0 });
      groups.get(id).list.push({ g, m: null }); const zc = new THREE.Box3().setFromBufferAttribute(g.attributes.position).getCenter(new THREE.Vector3()).z; groups.get(id).z += zc;
    });
    const parts = [];
    groups.forEach(gr => {
      const geo = mergeGeos(THREE, gr.list), mat = gr.mat, zc = gr.decal ? 99 : gr.z / gr.list.length;
      parts.push({ geo, color: mat.color.clone(), opacity: opts.opacityOf ? opts.opacityOf(gr, mat) : (mat.opacity == null ? 1 : mat.opacity), order: zc, decal: gr.decal, mat: gr.decal ? mat : null, translucent: true });
    });
    parts.sort((a, b) => a.order - b.order); parts.forEach((p, i) => { p.order = i + 1; }); // back to front
    return parts;
  }
  function buildSwitch(THREE, root, cfg) {
    root.updateMatrixWorld(true);
    // the front and rear faces are the broad plates: their milky haze is scaled down (hazeScale) so the art behind them stays vivid
    const parts = translucentParts(THREE, root, () => true, { opacityOf: (gr, mat) => (mat.opacity == null ? 1 : mat.opacity) * (/face/i.test(mat.name || '') && cfg.hazeScale != null ? cfg.hazeScale : 1) });
    const named = meshesOf(root), face = named.find(m => /front face/.test(nameOf(m))), hinge = named.find(m => /hinge/.test(nameOf(m)));
    if (!face || !hinge) throw new Error('the Switch case model is missing parts');
    // (fork) solidColor: the whole case (faces, rims, hinge) becomes ONE opaque colour, no see-through at all (the Switch 2's red, taken from a photo)
    if (cfg.solidColor != null) parts.forEach(p => { if (p.decal) return; p.opacity = 1; p.translucent = false; p.color = new THREE.Color(cfg.solidColor); });
    // (fork) The sleeve of a Switch (and Switch 2) case is one sheet folded round the spine, like the DVD cases': the front and the back
    // reach out to the spine's plane (xs) and the spine reaches out to theirs, so the three panels meet in the corners. The sheet leaves
    // the same border (edge, 3.5 mm on the model, measured on a photo of a real case) above, below and on the side opposite the spine.
    // (The case's corners were rounded with a 5.5 mm radius; the models now have a 2.5 mm one, closer to the real case.)
    // The art sheet lies just OUTSIDE the case's faces and hinge (not inside, behind them), so no clear haze is left over the art:
    // the clear plastic shows only in the border.
    const fb = new THREE.Box3().setFromObject(face), hb = new THREE.Box3().setFromObject(hinge), edge = .0035, zf = fb.max.z + .0003;
    const xs = hb.min.x - .0003, x1 = fb.max.x - edge, yS = fb.max.y - edge, y0 = -yS, y1 = yS;
    return {
      parts,
      front: quad(THREE, [xs, y0, zf], [x1, y0, zf], [x1, y1, zf], [xs, y1, zf]),
      back: quad(THREE, [x1, y0, -zf], [xs, y0, -zf], [xs, y1, -zf], [x1, y1, -zf]),
      spine: quad(THREE, [xs, y0, -zf], [xs, y0, zf], [xs, y1, zf], [xs, y1, -zf]), spine2: null, artOutside: true
    };
  }
  function buildPS3(THREE, root, cfg) {
    // the shell, the hinge and the Blu-ray mark; the disc tray, hub, the insert's outline lines inside and (fork) the blue clear header
    // on the front (its band, panel, lip, ridge and ends) are left out: that part of the case is as smooth as the rest of it
    const skip = n => /hub|tray|insert sleeve|retaining|header/.test(n);
    root.updateMatrixWorld(true);
    const bb = new THREE.Box3().setFromObject(meshesOf(root).find(m => /case shell/.test(nameOf(m)))), centre = bb.getCenter(new THREE.Vector3());
    const parts = translucentParts(THREE, root, n => !skip(n), {});
    // the case shell itself is white at the opacity asked for; look it up by its own big part (the one with the most triangles)
    let shellPart = null, most = -1; parts.forEach(p => { if (!p.decal && p.geo.index.count > most) { most = p.geo.index.count; shellPart = p; } });
    if (shellPart && cfg.shellOpacity != null) shellPart.opacity = cfg.shellOpacity;
    // (fork) what is left of the blue pieces (the thin seams and the spine ridge) goes the shell's own white, at its opacity
    if (shellPart) parts.forEach(p => { if (p !== shellPart && !p.decal) { p.color = shellPart.color.clone(); if (cfg.shellOpacity != null) p.opacity = cfg.shellOpacity; } });
    // the insert: 13:15, nearly the case's full width, a little off the bottom edge; what is left above is the clear header
    const halfW = (bb.max.x - bb.min.x) / 2 - .0025, bottom = bb.min.y + .0025, zf = bb.max.z + .0003, zb = bb.min.z - .0003, xs = bb.min.x - .0003;
    const top = bottom + (halfW - xs) / (13 / 15); // (fork) the insert's 13:15 now runs from the spine's plane (xs) to the right edge: see below
    // (fork) the Blu-ray mark was modelled sitting on the header band; with the band gone it would float, so it goes down onto the case
    // (fork) its uv was written the other way up (v = 0 at the bottom, but a glTF image starts at the top), so the mark came out upside down: v is turned round
    parts.forEach(p => { if (!p.decal) return; const a = p.geo.attributes.position, uv = p.geo.attributes.uv; for (let i = 0; i < a.count; i++) a.setZ(i, zf + .0003); a.needsUpdate = true; if (uv) { for (let i = 0; i < uv.count; i++) uv.setY(i, 1 - uv.getY(i)); uv.needsUpdate = true; } });
    return {
      parts,
      // (fork) one folded sheet: the front and the back reach out to the spine's plane (xs) and the spine from the back to the front,
      // so the three panels meet in the corners and no white shell shows between them
      front: quad(THREE, [xs, bottom, zf], [halfW, bottom, zf], [halfW, top, zf], [xs, top, zf]),
      back: quad(THREE, [halfW, bottom, zb], [xs, bottom, zb], [xs, top, zb], [halfW, top, zb]),
      spine: quad(THREE, [xs, bottom, zb], [xs, bottom, zf], [xs, top, zf], [xs, top, zb]), spine2: null,
      frame: bb // the case's own box: it sets the size and the centre (the header and the Blu-ray mark stand a little proud of it)
    };
  }
  const BUILDERS = { umd: buildUMD, jewel: buildJewel, dvd: buildDVD, box: buildBox, switch: buildSwitch, ps3: buildPS3 };

  // turns a builder's result into the shared template: one unit high, centred, with its materials
  function finish(THREE, raw) {
    const bb = new THREE.Box3(); raw.parts.forEach(p => { p.geo.computeBoundingBox(); if (!p.decal && !p.noSize) bb.union(p.geo.boundingBox); }); // (a decal can stick out past the case: it doesn't set the case's size)
    if (raw.frame) bb.copy(raw.frame);
    const sz = bb.getSize(new THREE.Vector3()), c = bb.getCenter(new THREE.Vector3()), k = 1 / sz.y;
    const norm = g => { if (!g) return g; const p = g.attributes.position; for (let i = 0; i < p.count; i++) p.setXYZ(i, (p.getX(i) - c.x) * k, (p.getY(i) - c.y) * k, (p.getZ(i) - c.z) * k); p.needsUpdate = true; g.computeBoundingBox(); g.computeBoundingSphere(); return g; };
    raw.parts.forEach(p => {
      norm(p.geo);
      if (p.decal) { p.mat = p.mat.clone(); p.mat.transparent = true; p.mat.depthWrite = false; p.mat.side = THREE.DoubleSide; p.mat.polygonOffset = true; p.mat.polygonOffsetFactor = -3; p.mat.polygonOffsetUnits = -3; }
      else if (p.translucent) p.mat = new THREE.MeshPhysicalMaterial({ color: p.color, transparent: true, opacity: p.opacity, roughness: .15, metalness: 0, clearcoat: .5, clearcoatRoughness: .12, depthWrite: false, side: THREE.DoubleSide });
      else p.mat = new THREE.MeshPhysicalMaterial({ color: p.color, roughness: .42, metalness: .02, clearcoat: .3, clearcoatRoughness: .4 });
    });
    ['front', 'back', 'spine', 'spine2'].forEach(n => norm(raw[n]));
    const sb = raw.spine.boundingBox, fb = raw.front.boundingBox;
    return { parts: raw.parts, front: raw.front, back: raw.back, spine: raw.spine, spine2: raw.spine2, W: (bb.max.x - bb.min.x) * k, D: (bb.max.z - bb.min.z) * k,
      spineAspect: Math.max(.02, Math.max(sb.max.z - sb.min.z, sb.max.x - sb.min.x) / Math.max(1e-6, sb.max.y - sb.min.y)), translucent: raw.parts.some(p => p.translucent), artOutside: !!raw.artOutside, frontBox: fb };
  }

  function loadTemplate(id) {
    if (tpls.has(id)) return Promise.resolve(tpls.get(id));
    if (loading.has(id)) return loading.get(id);
    const cfg = MODELS[id], THREE = T();
    const p = new window.BS3D.GLTFLoader().loadAsync(cfg.file).then(g => { const t = finish(THREE, BUILDERS[cfg.build](THREE, g.scene, cfg)); tpls.set(id, t); return t; })
      .catch(e => { console.warn('3D shelf model', id, e); failed = true; return null; })
      .finally(() => { loading.delete(id); });
    loading.set(id, p); return p;
  }

  // ---------- textures ----------
  function loadTex(url, cb) {
    const THREE = T(); let t = tex.get(url);
    if (t) { tex.delete(url); tex.set(url, t); if (t.userData.ok) cb(t); else t.userData.cbs.push(cb); return; }
    t = new THREE.Texture(); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy()); t.userData.cbs = [cb];
    // (fork) a cover that failed to load once (a thumbnail still being made, a busy disk) used to stay blank until the app was restarted:
    // it is now tried again, then with the full-size file instead of the thumbnail (?t=...), and a last time a few seconds later;
    // when every try fails, it is dropped from the cache so the next time the shelf asks for it, it starts over
    const full = url.replace(/([?&])t=\d+&?/, '$1').replace(/[?&]$/, ''), tries = [[url, 0], [url, 400], [full, 0], [full, 3000]];
    const attempt = n => {
      const im = new Image(); im.crossOrigin = 'anonymous'; im.decoding = 'async';
      im.onload = () => { t.image = im; t.needsUpdate = true; t.userData.ok = true; const c = t.userData.cbs; t.userData.cbs = []; c.forEach(f => f(t)); };
      im.onerror = () => { if (n + 1 < tries.length) setTimeout(() => attempt(n + 1), tries[n + 1][1]); else { if (tex.get(url) === t) tex.delete(url); t.userData.cbs = []; } };
      im.src = tries[n][0];
    };
    tex.set(url, t); attempt(0);
    if (tex.size > 90) { const [k, o] = tex.entries().next().value; tex.delete(k); try { o.dispose(); } catch {} }
  }
  function spineTex(title, bg, ink, aspect) { // the same drawing as the Inspect's, at the sleeve's own proportions
    const THREE = T(), h = 1024, w = Math.max(48, Math.min(512, Math.round(h * (aspect || .07)))), c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d');
    x.fillStyle = bg || '#111'; x.fillRect(0, 0, w, h);
    x.save(); x.translate(w / 2, h / 2); x.rotate(-Math.PI / 2); x.fillStyle = ink || '#fff'; x.font = '600 ' + Math.round(w * .5) + 'px Lexend, system-ui, sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle';
    const full = String(title || ''); let s = full; while (x.measureText(s).width > h * .88 && s.length > 4) s = s.slice(0, -2); if (s !== full) s += '…'; x.fillText(s, 0, 0); x.restore();
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
  }

  // ---------- one case on the shelf ----------
  // the floor reflection: the same model upside down under the floor, its alpha fading with the distance from the floor
  function fadeMat(color, sleeve, base) {
    const THREE = T(), m = new THREE.MeshBasicMaterial({ color, transparent: true, depthWrite: false, polygonOffset: !!sleeve, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    const u = { uA: { value: 0 }, uYf: { value: 0 }, uH: { value: 100 }, uB: { value: base == null ? 1 : base } }; m.userData.u = u;
    m.onBeforeCompile = sh => {
      Object.assign(sh.uniforms, u);
      sh.vertexShader = sh.vertexShader.replace('void main() {', 'varying float vWY;\nvoid main() {').replace('#include <begin_vertex>', '#include <begin_vertex>\n vWY = (modelMatrix * vec4(transformed, 1.0)).y;');
      sh.fragmentShader = sh.fragmentShader.replace('void main() {', 'uniform float uA; uniform float uYf; uniform float uH; uniform float uB; varying float vWY;\nvoid main() {')
        .replace('#include <dithering_fragment>', '#include <dithering_fragment>\n gl_FragColor.a *= uB * uA * clamp(1.0 - (uYf - vWY) / uH, 0.0, 1.0);');
    };
    return m;
  }

  function makeItem(slot) {
    const THREE = T(), g = slot.g, root = new THREE.Group(), body = new THREE.Group(); root.add(body);
    const sleeve = () => new THREE.MeshPhysicalMaterial({ color: 0x2a2d36, roughness: .6, metalness: 0, clearcoat: .55, clearcoatRoughness: .22, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    const mats = { front: sleeve(), back: sleeve(), spine: sleeve() }; if (tpl.spine2) mats.spine2 = sleeve();
    const meshes = [];
    tpl.parts.forEach(p => { const m = new THREE.Mesh(p.geo, p.mat); m.userData.order = p.order; body.add(m); meshes.push(m); });
    ['front', 'back', 'spine', 'spine2'].forEach(k => { if (tpl[k]) { const m = new THREE.Mesh(tpl[k], mats[k]); m.userData.order = 0; body.add(m); meshes.push(m); } });
    scene.add(root);
    const it = { slot, g, root, mats, meshes, mir: null, mmats: null, shown: false, backReq: false, loaded: { front: false, back: false, spine: false }, rank: 0,
      c: { x: 0, z: 0, ry: 0, sp: 0, b: .8, a: 0 }, t: { x: 0, z: 0, ry: 0, sp: 0, b: .8, a: 0 }, first: true };
    const paint = (key, t) => { const keys = key === 'spine' && mats.spine2 ? ['spine', 'spine2'] : [key]; keys.forEach(k => { const m = mats[k]; m.map = t; m.color.setScalar(it.c.b); m.needsUpdate = true; if (it.mmats && it.mmats[k]) { it.mmats[k].map = t; it.mmats[k].color.setScalar(it.c.b); it.mmats[k].needsUpdate = true; } }); it.loaded[key] = true; dirty = true; kick(); };
    const put = (key, url) => loadTex(url, t => paint(key, t));
    try { const f = hooks.front && hooks.front(g); if (f) put('front', f); } catch {}
    try {
      const sp = hooks.spine && hooks.spine(g);
      if (sp) put('spine', sp);
      else { const st = (hooks.spineStyle && hooks.spineStyle(g)) || {}, t = spineTex(g.title, st.bg, st.ink, tpl.spineAspect); it.spineT = t; paint('spine', t); }
    } catch {}
    it.putBack = force => { if (it.loaded.back || it.backReq && !force) return; try { const b = hooks.back && hooks.back(g, !!force); if (b) { it.backReq = true; put('back', b); } } catch {} };
    return it;
  }
  function makeMirror(it) {
    const THREE = T(), grp = new THREE.Group(), mm = {}, parts = [];
    // (fork) artOutside (the PS1 and the Switches): the art lies OUTSIDE the case's own parts, as in the real shelf, where it hides them by depth.
    // The reflection has no depth, only painter's order, so there the art (and the silver frame) must be drawn AFTER the case's parts, or the
    // clear model and the black tray show over it
    const out = !!tpl.artOutside;
    tpl.parts.forEach(p => {
      if (p.decal && !out) return;
      const fm = fadeMat(p.color, !!p.decal, p.translucent ? p.opacity : 1); parts.push(fm); const m = new THREE.Mesh(p.geo, fm); m.userData.order = p.decal ? 6000 + p.order : p.order; grp.add(m);
    });
    ['front', 'back', 'spine', 'spine2'].forEach(k => { if (!tpl[k]) return; const fm = fadeMat(0xffffff, true, 1), mt = it.mats[k]; mm[k] = fm; if (mt.map) { fm.map = mt.map; fm.needsUpdate = true; } fm.color.setScalar(it.c.b); const m = new THREE.Mesh(tpl[k], fm); m.userData.order = out ? 5000 : 0; grp.add(m); });
    scene.add(grp); it.mir = grp; it.mmats = Object.assign({}, mm); it.mshell = parts;
  }
  function allMirrorMats(it) { return Object.values(it.mmats).concat(it.mshell); }
  function dropMirror(it) {
    if (!it.mir) return; scene.remove(it.mir); allMirrorMats(it).forEach(m => m.dispose()); it.mir = null; it.mmats = null; it.mshell = null;
  }
  function dropItem(it) {
    scene.remove(it.root); Object.values(it.mats).forEach(m => m.dispose()); if (it.spineT) it.spineT.dispose(); dropMirror(it);
  }

  // where a case is now, towards where app.js says it should be (the page's own cases glide with a CSS transition; this is the same, by hand)
  function apply(it) {
    const c = it.c, b = BH, yf = -b / 2 - GAP / 2;
    it.root.position.set(c.x, 0, c.z); it.root.rotation.y = c.ry + c.sp; it.root.scale.setScalar(b);
    Object.keys(it.mats).forEach(k => { const key = k === 'spine2' ? 'spine' : k; if (it.loaded[key]) it.mats[k].color.setScalar(c.b); });
    const base = it.rank * 20; it.meshes.forEach(m => { m.renderOrder = base + m.userData.order; });
    if (it.mir) {
      it.mir.visible = c.a > .004; it.mir.position.set(c.x, 2 * yf, c.z); it.mir.rotation.y = c.ry + c.sp; it.mir.scale.set(b, -b, b);
      allMirrorMats(it).forEach(m => { const u = m.userData.u; u.uA.value = c.a; u.uYf.value = yf; u.uH.value = .42 * b; });
      ['front', 'back', 'spine', 'spine2'].forEach(k => { if (it.mmats[k]) it.mmats[k].color.setScalar(c.b); });
      it.mir.children.forEach(m => { m.renderOrder = 100000 + base + m.userData.order; });
    }
  }
  function frame(now) {
    raf = 0; if (!on || !renderer) return;
    const dt = Math.min(.05, (now - last) / 1000 || .016); last = now;
    const k = 1 - Math.exp(-dt * 9); let moving = false;
    items.forEach(it => {
      ['x', 'z', 'ry', 'sp', 'b', 'a'].forEach(key => {
        const d = it.t[key] - it.c[key], eps = key === 'x' || key === 'z' ? .2 : key === 'ry' || key === 'sp' ? .0008 : .003;
        if (Math.abs(d) > eps) { it.c[key] += d * k; moving = true; } else it.c[key] = it.t[key];
      });
    });
    // the translucent cases are drawn far to near, so the ones in front blend over the ones behind them
    const order = [...items.values()].sort((a, b) => (b.c.x * b.c.x + (PERSP - b.c.z) * (PERSP - b.c.z)) - (a.c.x * a.c.x + (PERSP - a.c.z) * (PERSP - a.c.z)));
    order.forEach((it, i) => { it.rank = i; });
    items.forEach(apply);
    try { renderer.render(scene, camera); } catch (e) { console.warn('3D shelf render', e); fail(); return; }
    dirty = false;
    if (moving) raf = requestAnimationFrame(frame);
  }
  function kick() { if (raf || !on || !renderer) return; last = performance.now(); raf = requestAnimationFrame(frame); }

  // something went wrong: back to the page's own cases
  function fail() { failed = true; stop(); try { hooks.onFail && hooks.onFail(); } catch {} }

  // ---------- the API app.js uses ----------
  async function start(id, h, hk) {
    if (on && sysId === id) return true;
    if (on) stop();
    if (!supports(id) || !ensure()) return false;
    host = h; hooks = hk || {}; sysId = id;
    const t = await loadTemplate(id); if (!t || failed || !renderer) return false;
    if (host !== h) return false;
    tpl = t;
    host.insertBefore(canvas, host.firstChild); // behind the page's own (now invisible) cases, in front of the backdrop
    if (!ro) ro = new ResizeObserver(() => resize()); ro.observe(host);
    on = true; resize(); dirty = true;
    try { hooks.onStart && hooks.onStart(); } catch {}
    return true;
  }
  function stop() {
    on = false; if (raf) { cancelAnimationFrame(raf); raf = 0; }
    items.forEach(dropItem); items.clear();
    if (ro && host) try { ro.unobserve(host); } catch {}
    if (canvas && canvas.parentNode) canvas.parentNode.removeChild(canvas);
    sysId = null; tpl = null;
    try { hooks.onStop && hooks.onStop(); } catch {}
  }
  // p: { x, z, ry (degrees, as the page's case), sp (the selected case's flip / spin, degrees), sel, far, refl (floor reflection), bh, snap, flipped }
  function pose(slot, p) {
    if (!on || !tpl) return;
    BH = p.bh || BH;
    let it = items.get(slot);
    if (!it) { try { it = makeItem(slot); } catch (e) { console.warn('3D shelf case', e); fail(); return; } items.set(slot, it); }
    const t = it.t, ry = (p.ry || 0) * Math.PI / 180, sp = (p.sp || 0) * Math.PI / 180;
    t.x = p.x; t.z = p.z; t.ry = ry; t.sp = sp; t.b = p.sel ? 1 : .8; t.a = p.far ? 0 : p.sel ? .3 : p.refl ? .14 : 0;
    it.root.visible = !p.far;
    if (p.refl && !it.mir && !p.far) makeMirror(it); else if (!p.refl && it.mir) dropMirror(it);
    if (p.sel || p.refl) it.putBack(p.sel && p.flipped);
    if (it.first || p.snap) { Object.assign(it.c, it.t); it.first = false; }
    dirty = true; kick();
  }
  // the selected case's flip / spin (degrees), when it changes on its own (Flip, dragging it round)
  function spin(slot, deg, flipped) { const it = items.get(slot); if (!it) return; it.t.sp = deg * Math.PI / 180; if (flipped) it.putBack(true); dirty = true; kick(); }
  function reset() { items.forEach(dropItem); items.clear(); dirty = true; kick(); }
  function remove(slot) { const it = items.get(slot); if (!it) return; dropItem(it); items.delete(slot); dirty = true; kick(); }
  return { supports, start, stop, pose, spin, reset, remove, _build: (id, root) => finish(T(), BUILDERS[MODELS[id].build](T(), root, MODELS[id])), get on() { return on; }, get id() { return sysId; }, get failed() { return failed; } };
})();
