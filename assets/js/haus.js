/* =========================================================
   Axion Studio — 3D-MODELL ZUM ANFASSEN (angebot.html, #modell)
   Führt die Leistung "3D-Modelle" vor: ein erfundenes Haus, das sich
   drehen lässt, seine Geschosse abhebt, durch jedes Stockwerk führt
   und Licht und Schatten zur eingestellten Uhrzeit zeigt.

   Gebaut in Blender, die Quellen liegen nicht im Repo.
   Blender rechnet auch das weiche Licht vor: Himmel, Lampen und das
   Sonnenlicht, das Wände und Böden zurückwerfen, je einmal für das
   geschlossene und das geöffnete Haus. Hier kommen nur die direkte
   Sonne und ihr Schatten dazu, denn die wandern mit der Uhrzeit.

   Zweite WebGL-Szene der Seite neben solar.js. Sie lädt im Hintergrund,
   sobald die Seite steht, und zeichnet danach nur, wenn sich etwas
   ändert und man sie sieht. Klappt etwas nicht, bleibt das Standbild.
   ========================================================= */
import * as THREE from "./vendor/three.module.js";

(() => {
  const stage = document.getElementById("haus");
  if (!stage) return;
  const canvas = stage.querySelector("canvas");
  const time = document.getElementById("hausZeit");
  const clock = document.getElementById("hausUhr");
  const views = document.getElementById("hausAnsicht"), pad = document.getElementById("hausGehen");
  const controls = document.getElementById("hausRegler");
  const nearer = document.getElementById("hausNah"), wider = document.getElementById("hausWeit");
  controls.hidden = false;   // hält den Platz frei, sichtbar erst mit .is-live

  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const small = window.matchMedia("(max-width: 900px)").matches;

  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const step = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

  const MID_X = 0.25, MID_Z = 1, PLOT_R = 14.3, FOOT = -0.95;   // Mitte, Umkreis und Unterkante des Grundstücks
  const TOPS = [[11.3, 6.5, 1], [7.8, 7.6, 1], [13.4, 5.3, 0]];   // Umkreis und Höhe von Dachkante, Kamin, Bäumen; 1 = geht beim Abheben mit hoch
  const TURN = 2 * Math.PI, NEAR = 0.2;   // NEAR: kleinster Bildausschnitt, also fünffach vergrößert
  const LIFT = { plot: 0, eg: 0, og: 3.4, dach: 7.2 };   // so weit gehen die Geschosse auseinander, gleich wie in Blender
  const FLOOR = { eg: 0.8, og: LIFT.og + 4.2 };   // Blickhöhe im Stockwerk, knapp über dem Boden

  // Lädt gleich nach dem Öffnen der Seite im Hintergrund, damit das Haus beim Hinscrollen schon dasteht.
  // Mit eingeschaltetem Datensparen erst kurz davor.
  const near = new Promise((ok) => new IntersectionObserver((entries, io) => {
    if (!entries.pop().isIntersecting) return;
    io.disconnect();
    ok();
  }, { rootMargin: "900px 0px" }).observe(stage));
  let begun = false;
  const begin = () => {
    if (begun) return;
    begun = true;
    const still = () => { controls.hidden = true; };   // Standbild und Text bleiben
    if (!able()) return still();
    load().catch(() => near.then(load)).then(build).catch(still);   // riss das Netz ab: beim Hinscrollen ein zweiter Versuch
  };
  near.then(begin);
  if (!navigator.connection?.saveData) {
    if (document.readyState === "complete") setTimeout(begin);   // erst, wenn dieses Skript ganz gelesen ist
    else window.addEventListener("load", begin, { once: true });
  }

  /* ---------- LADEN ---------- */
  const file = (name) => new URL(`../models/haus/${name}`, import.meta.url).href + new URL(import.meta.url).search;   // gleicher Cache-Stempel wie dieses Skript
  const get = async (name) => {
    const r = await fetch(file(name));
    if (!r.ok) throw new Error(name);
    return r;
  };
  // Als ImageBitmap entpackt der Browser nebenher, sonst hält das große Stoffbild die Seite an
  const bitmap = async (name, size = {}) => createImageBitmap(await (await get(name)).blob(), size);
  const picture = async (name) => { const img = new Image(); img.src = file(name); await img.decode(); return img; };
  // Lichtkarten liegen schon kopfüber in der Datei, so gehen sie ohne Umrechnen an die Grafikkarte
  // Auf kleinen Bildschirmen reicht die halbe Kantenlänge, das spart dort rund 60 MB Speicher
  const light = (name) => bitmap(`licht-${name}.webp`, small ? { resizeWidth: 1024, resizeHeight: 1024, resizeQuality: "high" } : {});

  function able() {
    const gl = document.createElement("canvas").getContext("webgl2");
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
    return !!gl;
  }

  async function load() {
    const maps = ["himmel-zu", "himmel-auf", "lampe-zu", "lampe-auf", "sonne-zu", "sonne-auf"];
    const [bin, stoffe, blatt, ...licht] = await Promise.all([
      get("haus.bin").then((r) => r.arrayBuffer()).then(unzip),
      bitmap("stoffe.webp"), picture("blatt.webp"), ...maps.map(light),
    ]);
    return { bin, stoffe, blatt, licht };
  }

  /* Das Aufbauen dauert auf schwachen Geräten über eine Sekunde. In Häppchen bleibt die Seite dabei scrollbar. */
  let since = 0;
  const breathe = async () => {
    if (performance.now() - since < 12) return;
    await new Promise((ok) => setTimeout(ok));
    since = performance.now();
  };

  /* gzip von Hand (RFC 1951): DecompressionStream lässt WebKit, die Technik hinter Safari, immer wieder abstürzen */
  async function unzip(buffer) {
    const z = new Uint8Array(buffer), out = new Uint8Array(new DataView(buffer).getUint32(z.length - 4, true));
    if (z[0] !== 31 || z[1] !== 139 || z[3]) throw new Error("haus.bin");   // packen.py schreibt den kurzen Kopf ohne Dateinamen
    let at = 10, to = 0, hold = 0, left = 0;
    const need = (n) => { while (left < n) { hold |= z[at++] << left; left += 8; } };
    const bits = (n) => { need(n); const v = hold & ((1 << n) - 1); hold >>>= n; left -= n; return v; };
    const table = (lens) => {   // je Bitmuster: Zeichen und Länge seines Codes
      const max = Math.max(...lens), t = new Uint16Array(1 << max);
      for (let b = 1, code = 0; b <= max; b++, code <<= 1) lens.forEach((l, s) => {
        if (l !== b) return;
        let i = 0;
        for (let k = 0; k < b; k++) i |= ((code >> k) & 1) << (b - 1 - k);
        for (; i < t.length; i += 1 << b) t[i] = (s << 4) | b;
        code++;
      });
      return t;
    };
    const next = (t) => { need(15); const e = t[hold & (t.length - 1)], b = e & 15; hold >>>= b; left -= b; return e >> 4; };
    const steps = (n, from, extra) => Array.from({ length: n }, (_, i) => { const e = Math.max(0, extra(i)), v = from; from += 1 << e; return [v, e]; });
    const LEN = [...steps(28, 3, (i) => (i >> 2) - 1), [258, 0]], DIST = steps(30, 1, (i) => (i >> 1) - 1);
    const ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
    for (let last = 0; !last;) {
      last = bits(1);
      const kind = bits(2);
      if (!kind) {   // ungepackt
        at -= left >> 3; hold = left = 0;
        const n = z[at] | (z[at + 1] << 8);
        out.set(z.subarray(at + 4, at + 4 + n), to);
        at += 4 + n; to += n;
        continue;
      }
      let lens = Uint8Array.from({ length: 320 }, (_, i) => (i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : i < 288 ? 8 : 5)), split = 288;
      if (kind === 2) {
        split = bits(5) + 257;
        const all = split + bits(5) + 1, short = new Uint8Array(19);
        for (let i = 0, n = bits(4) + 4; i < n; i++) short[ORDER[i]] = bits(3);
        const t = table(short);
        lens = new Uint8Array(all);
        for (let i = 0; i < all;) {
          const s = next(t);
          if (s < 16) { lens[i++] = s; continue; }
          const n = s === 16 ? 3 + bits(2) : s === 17 ? 3 + bits(3) : 11 + bits(7);
          lens.fill(s === 16 ? lens[i - 1] : 0, i, i += n);
        }
      }
      const lit = table(lens.subarray(0, split)), dist = table(lens.subarray(split));
      for (let n = 0, s; (s = next(lit)) !== 256; n++) {
        if (s < 256) out[to++] = s;
        else {
          const [a, x] = LEN[s - 257];
          let l = a + bits(x);
          const [d, y] = DIST[next(dist)];
          for (let f = to - d - bits(y); l--;) out[to++] = out[f++];
        }
        if (!(n & 4095)) {
          if (at > z.length + 4) throw new Error("haus.bin");   // abgeschnittene Datei
          await breathe();
        }
      }
    }
    return out.buffer;
  }

  /* haus.bin: Länge, Verzeichnis (JSON), dann die Zahlen spaltenweise als Differenzen, nach Bytes getrennt (packen.py) */
  function reader(bin) {
    const bytes = new Uint8Array(bin), size = new DataView(bin).getUint32(0, true);
    const head = JSON.parse(new TextDecoder().decode(bytes.subarray(4, 4 + size)));
    let at = 4 + size;
    const take = (n, k, b, delta = true) => {
      const out = new Int32Array(n * k), mask = 2 ** (8 * b) - 1;
      for (let c = 0; c < k; c++) {
        for (let s = 0; s < b; s++, at += n) for (let i = 0; i < n; i++) out[i * k + c] |= bytes[at + i] << (8 * s);
        if (delta) for (let i = 1; i < n; i++) out[i * k + c] = (out[i * k + c] + out[(i - 1) * k + c]) & mask;
      }
      return out;
    };
    const scaled = (n, k, o, by = 1) => {
      const t = take(n, k, 2), out = new Float32Array(n * k);
      for (let c = 0; c < k; c++) {
        const a = o[c] * by, f = (o[k + c] / 65535) * by;
        for (let i = c; i < out.length; i += k) out[i] = a + t[i] * f;
      }
      return out;
    };
    const mesh = (e) => {
      const g = new THREE.BufferGeometry(), set = (name, a, k, norm) => g.setAttribute(name, new THREE.BufferAttribute(a, k, norm));
      set("position", scaled(e.n, 3, e.o), 3);
      const o = take(e.n, 2, 1), nor = new Float32Array(e.n * 3);
      for (let i = 0; i < e.n; i++) {
        let x = o[i * 2] / 127 - 1, y = o[i * 2 + 1] / 127 - 1;
        const z = 1 - Math.abs(x) - Math.abs(y);
        if (z < 0) { const a = Math.abs(x); x = (1 - Math.abs(y)) * (x < 0 ? -1 : 1); y = (1 - a) * (y < 0 ? -1 : 1); }
        const l = Math.sqrt(x * x + y * y + z * z);
        nor[i * 3] = x / l; nor[i * 3 + 1] = y / l; nor[i * 3 + 2] = z / l;
      }
      set("normal", nor, 3);
      if (e.u) set("uv", scaled(e.n, 2, e.u, 1 / (head.stoffe[e.m][3] || 1)), 2);
      if (e.k) set("karte", new Uint16Array(take(e.n, 2, 2)), 2, true);
      if (e.t) set("color", new Uint8Array(take(e.n, 3, 1)), 3, true);
      if (e.l) {
        const l = take(e.n, 8, 1), a = new Uint8Array(e.n * 4), b = new Uint8Array(e.n * 4);
        for (let i = 0; i < e.n * 8; i++) (i % 8 < 4 ? a : b)[(i >> 3) * 4 + (i % 4)] = l[i];
        set("lichtA", a, 4, true);
        set("lichtB", b, 4, true);
      }
      const code = take(e.i, 1, 3, false), idx = e.n > 65535 ? new Uint32Array(e.i) : new Uint16Array(e.i);
      for (let i = 0, top = 0; i < e.i; i++) { idx[i] = top - code[i]; if (idx[i] === top) top++; }
      g.setIndex(new THREE.BufferAttribute(idx, 1));
      return g;
    };
    return { head, take, scaled, mesh };
  }

  /* ---------- BAUEN ---------- */
  async function build({ bin, stoffe, blatt, licht }) {
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: "high-performance" });
    renderer.debug.checkShaderErrors = false;   // die Abfrage hält die Seite an, bis die Grafikkarte fertig ist
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.shadowMap.autoUpdate = false;   // die Kamera kreist, das Haus steht: Schatten nur bei Bedarf

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(28, 1, 1, 160);
    const { head, take, scaled, mesh } = reader(bin);

    const texture = (img, more) => Object.assign(new THREE.Texture(img), { needsUpdate: true, ...more });
    const flat = { flipY: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false };
    const U = {
      uAuf: { value: 0 }, uHimmel: { value: new THREE.Color() }, uSonne: { value: new THREE.Color() }, uLampe: { value: new THREE.Color() },
      uMax: { value: new THREE.Vector3(head.max.himmel, head.max.lampe, head.max.sonne) },
      uZeit: { value: 0 }, uSpiegel: { value: 0 },   // Wellen, Höhe des Wassers
    };
    const GONE = { og: { value: 0 }, dach: { value: 0 } };   // 1 = aufgelöst, damit man in das Stockwerk darunter schaut
    const MAPS = ["uHZ", "uHA", "uLZ", "uLA", "uSZ", "uSA"];
    MAPS.forEach((u, i) => {
      U[u] = { value: texture(licht[i], i < 4 ? { ...flat, format: THREE.RedFormat } : flat) };
    });

    /* Der Himmel, der sich in Glas, Wasser und Metall spiegelt: Verlauf, Wolken, dunkle Baumreihe am Horizont */
    const dome = new THREE.Mesh(new THREE.SphereGeometry(50, 48, 24), new THREE.ShaderMaterial({
      side: THREE.BackSide,
      vertexShader: "varying vec3 d; void main() { d = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
      fragmentShader: `varying vec3 d;
        float n(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
          #define H(q) fract(sin(dot(q, vec2(127.1, 311.7))) * 43758.5453)
          return mix(mix(H(i), H(i + vec2(1, 0)), f.x), mix(H(i + vec2(0, 1)), H(i + vec2(1, 1)), f.x), f.y); }
        void main() {
          vec3 v = normalize(d); float a = atan(v.x, v.z) * 3.0;
          vec3 c = mix(vec3(1.25), vec3(0.55, 0.66, 0.85), smoothstep(0.0, 0.75, v.y));
          vec2 w = v.xz / max(v.y + 0.12, 0.05) * 1.3;
          c = mix(c, vec3(1.7), smoothstep(0.5, 0.8, n(w) * 0.65 + n(w * 2.7) * 0.35) * 0.6 * smoothstep(0.03, 0.25, v.y));
          float t = 0.07 + 0.09 * n(vec2(a * 2.0, 1.0)) + 0.04 * n(vec2(a * 9.0, 4.0));
          gl_FragColor = vec4(mix(vec3(0.1, 0.12, 0.09), c, smoothstep(t - 0.015, t + 0.03, v.y)), 1.0);
        }`,
    }));
    const sky = new THREE.Scene().add(dome);
    const reflect = () => {
      const pmrem = new THREE.PMREMGenerator(renderer);
      scene.environment = pmrem.fromScene(sky, 0, 1, 100).texture;
      pmrem.dispose();
    };
    renderer.setRenderTarget(new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType }));
    renderer.compile(sky, camera);   // schon anstoßen, gebraucht wird er erst nach den Netzen
    renderer.setRenderTarget(null);

    /* ---------- MATERIAL: Standardmaterial, dem das gebackene Licht den Himmel ersetzt ---------- */
    const aniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    const cloth = head.bilder.map((_, i) => {
      const c = document.createElement("canvas");   // willReadFrequently hält sie im Hauptspeicher, so überleben sie einen Absturz des Grafiktreibers
      c.width = c.height = 512;
      c.getContext("2d", { willReadFrequently: true }).drawImage(stoffe, (i % 4) * 512, Math.floor(i / 4) * 512, 512, 512, 0, 0, 512, 512);
      return texture(c, { wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, colorSpace: THREE.SRGBColorSpace, anisotropy: aniso });
    });
    stoffe.close();   // entpackt 16 MB, ab hier stecken die Stoffe in cloth
    const leafMap = texture(blatt, { colorSpace: THREE.SRGBColorSpace, anisotropy: 4 });
    const PLANT = new Set(["leaf", "grass"]);
    const LIGHT = `
      vec3 gHimmel; vec3 gLampe; vec3 gSonne;
      void backlicht() {
        #ifdef KARTE
          float h = mix(texture2D(uHZ, vKarte).r, texture2D(uHA, vKarte).r, uAuf), l = mix(texture2D(uLZ, vKarte).r, texture2D(uLA, vKarte).r, uAuf);
          vec3 s = mix(texture2D(uSZ, vKarte).rgb, texture2D(uSA, vKarte).rgb, uAuf);
          gHimmel = h * h * uMax.x * uHimmel; gLampe = l * l * uMax.y * uLampe; gSonne = s * s * uMax.z * uSonne;
        #else
          gHimmel = vLicht.x * uHimmel; gLampe = vLicht.y * uLampe; gSonne = vLicht.z * vTon * uSonne;
        #endif
      }`;
    const made = {};
    const material = (name, kind, level) => made[name + kind + (GONE[level] ? level : "")] ||= (() => {
      const [hex, roughness, metalness, , pic] = head.stoffe[name], plant = PLANT.has(name), clear = name === "glass" || name === "water";
      const m = new THREE.MeshStandardMaterial({ name, color: `#${name === "leaf" ? "ffffff" : hex}`, roughness, metalness });
      if (pic >= 0) m.map = cloth[pic];
      if (name === "leaf") Object.assign(m, { map: leafMap, alphaTest: 0.45, alphaToCoverage: true });
      if (plant || name === "bark" || name === "book") m.vertexColors = true;
      if (plant || name === "curtain") m.side = THREE.DoubleSide;
      if (clear) Object.assign(m, { transparent: true, depthWrite: false });
      if (name === "glow") m.emissive.set(0xffb46a);
      if (name === "pool") Object.assign(m, { emissive: new THREE.Color(0x49c8e8), emissiveMap: m.map });
      m.defines = { ...m.defines, [kind.toUpperCase()]: "" };
      if (clear) m.defines.KLAR = "";
      if (name === "water") m.defines.WASSER = "";
      if (name === "pool") m.defines.BECKEN = "";
      if (GONE[level]) m.defines.WEG = "";
      if (name === "lawn") m.defines.WIESE = "";
      if (plant) m.defines.PFLANZE = "";
      m.customProgramCacheKey = () => "haus";   // was sich unterscheidet, steht in defines: ein Dutzend Shader statt fünfzig
      m.onBeforeCompile = (s) => {
        Object.assign(s.uniforms, U, { uWeg: GONE[level] || { value: 0 } });
        s.vertexShader = s.vertexShader.replace("#include <common>", `#include <common>
          uniform float uAuf; uniform vec3 uMax; varying vec3 vOrt;
          #ifdef KARTE
            attribute vec2 karte; varying vec2 vKarte;
          #else
            varying vec3 vLicht; varying vec3 vTon;
          #endif
          #ifdef PUNKT
            attribute vec4 lichtA; attribute vec4 lichtB;
          #endif
          #ifdef ORT
            attribute vec3 ortA; attribute vec3 ortB;
          #endif`).replace("#include <begin_vertex>", `#include <begin_vertex>
          vOrt = position;
          #ifdef KARTE
            vKarte = karte;
          #endif
          #ifdef PUNKT
            vec3 z = vec3(lichtA.x, lichtA.z, lichtB.x), a = vec3(lichtA.y, lichtA.w, lichtB.y);
            vLicht = mix(z * z, a * a, uAuf) * uMax;
            vTon = vec3(lichtB.z * 2.55, 0.0, lichtB.w * 2.55); vTon.g = max(0.0, (1.0 - 0.2126 * vTon.r - 0.0722 * vTon.b) / 0.7152);
          #endif
          #ifdef ORT
            vec3 z = vec3(ortA.x, ortA.z, ortB.x), a = vec3(ortA.y, ortB.z, ortB.y);
            float oben = normalize(mat3(instanceMatrix) * normal).y;
            vLicht = mix(z * z, a * a, uAuf) * uMax * vec3(0.62 + 0.38 * oben, 0.8, 1.0); vTon = vec3(1.0);
          #endif`);
        s.fragmentShader = s.fragmentShader.replace("#include <common>", `#include <common>
          uniform sampler2D uHZ, uHA, uLZ, uLA, uSZ, uSA; uniform float uAuf; uniform vec3 uMax, uHimmel, uSonne, uLampe; uniform float uZeit, uSpiegel, uWeg; varying vec3 vOrt;
          #ifdef BECKEN
            float netz(vec2 p) {   // Lichtnetz, das die Wellen auf den Beckenboden werfen
              p = mod(p * 3.1, 6.2832) - 250.0; vec2 i = p; float c = 1.0;
              for (int n = 1; n < 5; n++) {
                float t = uZeit * (1.0 - 3.5 / float(n));
                i = p + vec2(cos(t - i.x) + sin(t + i.y), sin(t - i.y) + cos(t + i.x));
                c += 1.0 / length(vec2(p.x * 0.005 / sin(i.x + t), p.y * 0.005 / cos(i.y + t)));
              }
              return pow(abs(1.17 - pow(c / 4.0, 1.4)), 8.0);
            }
          #endif
          #ifdef KARTE
            varying vec2 vKarte;
          #else
            varying vec3 vLicht; varying vec3 vTon;
          #endif
          ${LIGHT}`)
          .replace("#include <map_fragment>", `#include <map_fragment>
          #ifdef WEG
            if (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) < uWeg) discard;
          #endif
          #ifdef BECKEN
            float tief = max(0.0, uSpiegel - vOrt.y);
            vec2 welle = vOrt.xz * 4.3 + vOrt.y * 3.0;   // Lichtbrechung: Die Fliesen schwimmen
            diffuseColor.rgb = diffuse * texture2D(map, vMapUv + 0.014 * min(1.0, tief * 2.0) * (sin(welle.yx * 1.9 + uZeit * 1.7) + sin(welle * 3.1 + welle.yx - uZeit * 2.3))).rgb;
            diffuseColor.rgb *= exp(-tief * vec3(0.75, 0.13, 0.08)) * (0.8 + 1.7 * min(1.0, netz(vOrt.xz + vOrt.y * 0.4)) * smoothstep(0.0, 0.2, tief));
          #endif
          #ifdef WIESE
            diffuseColor.rgb *= 0.55 + 1.6 * texture2D(map, vMapUv * 0.173).g + 1.2 * texture2D(map, vMapUv.yx * 0.061).g;
          #endif`)
          .replace("#include <alphatest_fragment>", `#ifdef USE_ALPHATEST
            diffuseColor.a = smoothstep(alphaTest, alphaTest + max(fwidth(diffuseColor.a), 0.001), diffuseColor.a);
            if (diffuseColor.a < 0.02) discard;
          #endif`)
          .replace("#include <normal_fragment_begin>", THREE.ShaderChunk.normal_fragment_begin.replace("float faceDirection = gl_FrontFacing ? 1.0 : - 1.0;", `
          #ifdef PFLANZE
            float faceDirection = 1.0;
          #else
            float faceDirection = gl_FrontFacing ? 1.0 : -1.0;
          #endif`) + `
          #ifdef WASSER
            vec2 q = vOrt.xz + 0.22 * vec2(sin(vOrt.z * 2.3 + uZeit), sin(vOrt.x * 1.9 - uZeit * 0.8));
            vec2 w = vec2(0.8, 0.6) * cos(dot(q, vec2(0.8, 0.6)) * 6.1 + uZeit * 1.9) + vec2(-0.45, 0.89) * cos(dot(q, vec2(-0.45, 0.89)) * 9.7 + uZeit * 2.3)
              + 0.8 * vec2(0.97, -0.24) * cos(dot(q, vec2(0.97, -0.24)) * 15.3 - uZeit * 2.9) + 0.7 * vec2(-0.7, -0.71) * cos(dot(q, vec2(-0.7, -0.71)) * 23.9 - uZeit * 3.7);
            w *= 0.028 / (1.0 + 22.0 * max(fwidth(vOrt.x), fwidth(vOrt.z)));   // in der Ferne glatt, sonst Streifen
            normal = normalize(normal + (viewMatrix * vec4(w.x, 0.0, w.y, 0.0)).xyz);
          #endif`)
          .replace("#include <lights_physical_pars_fragment>", THREE.ShaderChunk.lights_physical_pars_fragment.replace("float dotNL = saturate( dot( geometryNormal, directLight.direction ) );", `
          #ifdef PFLANZE
            float dotNL = saturate(0.42 + 0.58 * dot(geometryNormal, directLight.direction));   // Laub lässt Sonne durch
          #else
            float dotNL = saturate(dot(geometryNormal, directLight.direction));
          #endif`))
          .replace("#include <lights_fragment_maps>", `backlicht();
          iblIrradiance += PI * (gHimmel + gLampe + gSonne);
          #ifdef USE_ENVMAP
            #ifdef WASSER
              radiance += getIBLRadiance(geometryViewDir, geometryNormal, 0.16) * uHimmel;
            #elif defined(KLAR)
              radiance += getIBLRadiance(geometryViewDir, geometryNormal, material.roughness) * uHimmel;
            #else
              radiance += getIBLRadiance(geometryViewDir, geometryNormal, material.roughness) * gHimmel + gLampe + gSonne;
            #endif
          #endif`)
          .replace("#include <opaque_fragment>", `
          #ifdef KLAR
            float fresnel = pow(1.0 - saturate(abs(dot(geometryNormal, geometryViewDir))), 5.0);
            #ifdef WASSER
              float decke = 0.26 + 0.74 * fresnel;
              outgoingLight = (vec3(0.03, 0.3, 0.38) * (gHimmel + 0.5 * uSonne) * 0.22 + radiance * (0.05 + 0.95 * fresnel) + reflectedLight.directSpecular) / decke;
              diffuseColor.a = decke;
            #else
              diffuseColor.a = 0.07 + 0.93 * fresnel;
              outgoingLight = radiance + reflectedLight.directSpecular / max(diffuseColor.a, 0.1);
            #endif
          #endif
          #ifdef PFLANZE
            gl_FragColor = vec4(reflectedLight.directDiffuse + reflectedLight.indirectDiffuse, diffuseColor.a);   // ohne Glanz, sonst blitzen Blätter im Gegenlicht
          #else
            #include <opaque_fragment>
          #endif`);
      };
      return m;
    })();

    const levels = Object.fromEntries(Object.keys(LIFT).map((k) => [k, new THREE.Group()]));
    scene.add(...Object.values(levels));
    const depth = {}, casts = { og: [], dach: [] };
    const add = (obj, name, level) => {
      const clear = name === "glass" || name === "water";
      obj.castShadow = !clear && name !== "glow" && name !== "soil";
      obj.receiveShadow = !clear;
      obj.renderOrder = clear ? 1 : 0;
      // Eigenes Material für den Schatten: Das von three entstünde erst im ersten Bild und hielte es auf
      const m = obj.material, wide = m.side === THREE.DoubleSide;
      if (obj.castShadow) obj.customDepthMaterial = depth[[wide, !!obj.isInstancedMesh, m.alphaTest]] ||= new THREE.MeshDepthMaterial({
        depthPacking: THREE.RGBADepthPacking, side: wide ? THREE.DoubleSide : THREE.BackSide, map: m.alphaTest ? m.map : null, alphaTest: m.alphaTest,
      });
      if (obj.castShadow) casts[level]?.push(obj);
      levels[level].add(obj);
      return obj;
    };
    for (const e of head.netze) {
      const o = add(new THREE.Mesh(mesh(e), material(e.m, e.k ? "karte" : "punkt", e.e)), e.m, e.e);
      if (e.m === "water") { o.geometry.computeBoundingBox(); U.uSpiegel.value = o.geometry.boundingBox.max.y; }
      await breathe();
    }
    const lawn = [];
    for (const v of head.vorlagen) {
      const parts = [];
      for (const e of v.teile) parts.push([e.m, mesh(e)]);
      for (const { e: level, n, o } of v.orte) {
        const p = scaled(n, 5, o), l = take(n, 6, 1), A = new Uint8Array(n * 3), B = new Uint8Array(n * 3);
        for (let i = 0; i < n; i++) {   // himmel zu/auf, lampe zu/auf, sonne zu/auf
          A.set([l[i * 6], l[i * 6 + 1], l[i * 6 + 2]], i * 3);
          B.set([l[i * 6 + 4], l[i * 6 + 5], l[i * 6 + 3]], i * 3);
        }
        const grassy = v.name === "rasen";
        if (grassy && small) continue;   // am Handy sieht man die kurzen Halme nicht
        const m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0);
        for (const [name, base] of parts) {
          const g = base.clone();
          g.setAttribute("ortA", new THREE.InstancedBufferAttribute(A, 3, true));
          g.setAttribute("ortB", new THREE.InstancedBufferAttribute(B, 3, true));
          const inst = new THREE.InstancedMesh(g, material(name, "ort", level), n);
          for (let i = 0; i < n; i++) {
            const [x, y, z, a, s] = p.subarray(i * 5, i * 5 + 5);
            inst.setMatrixAt(i, m.compose(new THREE.Vector3(x, y, z), q.setFromAxisAngle(up, (a * Math.PI) / 180), new THREE.Vector3(s, s, s)));
          }
          add(inst, name, level);
          if (grassy) { inst.castShadow = false; lawn.push(inst); }
          await breathe();
        }
      }
    }

    const sun = new THREE.DirectionalLight(0xffffff, 3);
    sun.castShadow = true;
    sun.shadow.mapSize.setScalar(small ? 1536 : 3072);
    Object.assign(sun.shadow.camera, { near: 5, far: 90 });
    sun.shadow.bias = -0.0003;
    sun.shadow.normalBias = 0.03;
    sun.target.position.set(MID_X, 0, MID_Z);
    scene.add(sun, sun.target);

    /* ---------- TAGESLAUF: Sonne von rechts (Ost) nach links (West) ---------- */
    const C = (hex, k = 1) => new THREE.Color(hex).multiplyScalar(k);
    const LOW = C(0xffb074), HIGH = C(0xfff0dc), MOON = C(0xa3b4dc);
    const NIGHT = C(0x5a76a6, 0.42), DUSK = C(0x93a3c8, 0.62), DAY = C(0xc3d6f5, 1.05), WARM = C(0xffbd80, 2.8);
    const RISE = 6, SET = 20.5;
    const daylight = (h) => {
      const d = (h - RISE) / (SET - RISE), up = Math.sin(Math.PI * clamp(d, -0.15, 1.15));
      const day = step(-0.05, 0.42, up), night = 1 - step(-0.05, 0.3, up);
      if (up > 0) {
        sun.position.set(Math.cos(Math.PI * d) * 40, 5 + up * 34, 24);
        sun.color.copy(LOW).lerp(HIGH, step(0.08, 0.6, up));
        sun.intensity = 4.4 * step(0, 0.25, up);
      } else {
        sun.position.set(-18, 34, 20);
        sun.color.copy(MOON);
        sun.intensity = 0.35 * step(0, 0.2, -up);
      }
      U.uHimmel.value.copy(NIGHT).lerp(DUSK, step(-0.12, 0.12, up)).lerp(DAY, step(0.1, 0.5, up));
      U.uSonne.value.copy(sun.color).multiplyScalar(sun.intensity / Math.PI);
      U.uLampe.value.copy(WARM).multiplyScalar(night);
      for (const k in made) if (made[k].name === "glow") made[k].emissiveIntensity = 0.15 + 5 * night;
        else if (made[k].name === "pool") made[k].emissiveIntensity = 0.7 * night;
      renderer.toneMappingExposure = 1.05 + 0.3 * night;
      stage.style.setProperty("--tag", day.toFixed(3));
      renderer.shadowMap.needsUpdate = true;
    };

    /* ---------- ZUSTAND ---------- */
    const hour = () => parseFloat(time.value);
    let yaw = -0.62, yawTo = yaw, pitch = 0.42, pitchTo = pitch, apart = 0, apartTo = 0;   // steht vom ersten Bild an fertig da
    let touched = reduce, visible = false, running = false, last = 0;
    let weak = false, lost = false, timed = 0, frames = 0;
    const walk = new Map();   // gedrückte Pfeile
    let wide = 1, wideTo = 1, W = 1, H = 1, shift = 0;   // wide: Bildausschnitt, 1 = alles zu sehen
    let floor = null, inside = 0, high = 0;   // Stockwerk, wie weit man schon darin ist (0 bis 1), Höhe des Blicks
    const look = new THREE.Vector3(), aim = new THREE.Vector3();   // Punkt, um den sich alles dreht, und wohin er will
    const LAP = yaw + TURN;   // nach einer Runde bleibt es stehen und kostet keinen Strom mehr

    const place = () => {
      for (const name of Object.keys(LIFT)) levels[name].position.y = LIFT[name] * apart;
      U.uAuf.value = step(0, 0.55, apart);
      const r = 17 + 3 * apart;
      Object.assign(sun.shadow.camera, { left: -r, right: r, top: r, bottom: -r });
      sun.shadow.camera.updateProjectionMatrix();
      renderer.shadowMap.needsUpdate = true;
    };
    const setHour = (h) => {
      time.value = h;
      const v = hour(), hh = Math.floor(v), mm = Math.round((v - hh) * 60);
      const text = `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
      if (clock.textContent !== text) { clock.textContent = text; time.setAttribute("aria-valuetext", text); }
      daylight(v);
    };
    const resize = () => {
      const w = stage.clientWidth, h = stage.clientHeight, fine = weak ? 1 : Math.min(window.devicePixelRatio, small ? 1.5 : 2);
      if (!w || !h || (w === W && h === H && fine === renderer.getPixelRatio())) return;   // setSize leert das Bild, auch bei gleicher Größe
      W = w; H = h;
      shift = w > 900 ? 0.12 + 0.07 * clamp((1300 - w) / 400, 0, 1) : 0;   // am Rechner steht links die Überschrift, das Haus rückt nach rechts, auf schmalen Fenstern weiter
      renderer.setPixelRatio(fine);
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      if (stage.classList.contains("is-live")) draw();   // sofort und auch ungesehen: setSize leert das Bild, das Standbild ist schon weg
      kick();
    };

    // Abstand und Blickhöhe genau so, dass in jeder Drehung alles ins Bild passt und oben wie unten gleich viel Luft bleibt
    const t = Math.tan((camera.fov * Math.PI) / 360);
    const fit = (tilt, lift = apart) => {
      const s = Math.sin(tilt), c = Math.cos(tilt);
      const low = (PLOT_R * s - FOOT * c) / t + PLOT_R * c + FOOT * s;
      const { og, dach } = GONE, tops = TOPS.map(([r, h, up]) => {
        const top = h + up * lift * (LIFT.dach + (LIFT.og - LIFT.dach) * dach.value);
        return [r, top + up * (3.4 - top) * og.value];
      });
      const y = Math.max(...tops.flatMap(([r, top]) => [r, -r].map((q) =>   // hintere und vordere Kante: Von schräg unten steht die vordere höher
        (((q * s + top * c) / t - q * c + top * s - low) * t) / (2 * c))));
      const side = camera.aspect * (1 - 2 * shift);
      return {
        mid: new THREE.Vector3(MID_X, y, MID_Z), dist: 1.03 * Math.max(Math.hypot(PLOT_R / (t * side), PLOT_R * c), low + y * (c / t - s)),
        rise: Math.max(...tops.map(([r, top]) => 0.6 * r * s + top * c)) - y * c, fall: 0.6 * PLOT_R * s + (y - FOOT) * c,   // so weit reicht es im Bild nach oben und unten
      };
    };
    const axes = (turn, tilt) => {   // vom Haus zur Kamera, nach rechts und nach oben im Bild
      const away = new THREE.Vector3(Math.sin(turn) * Math.cos(tilt), Math.sin(tilt), Math.cos(turn) * Math.cos(tilt)), right = new THREE.Vector3(Math.cos(turn), 0, -Math.sin(turn));
      return { away, right, up: away.clone().cross(right) };
    };
    // Hält den Blickpunkt am Haus, sonst schiebt man es ganz aus dem Bild. Ganz herausgezoomt liegt er wieder in der Mitte.
    // Im Stockwerk (part 1) bleibt er auf Höhe des Bodens, so geht man durch die Räume statt darüber.
    const loose = (wide) => Math.min(1, 2 - 2 * wide);
    const bound = (p, turn, tilt, wide, part = floor ? 1 : 0, level = FLOOR[floor] || 0) => {
      const { mid, rise, fall } = fit(tilt), { away, right, up } = axes(turn, tilt), free = loose(wide);
      p.sub(mid);
      const og = level / FLOOR.og, across = (9.5 - 2 * og) * free;   // oben enger: Neben dem Obergeschoss ist nur Luft
      const flat = new THREE.Vector3(clamp(p.x, -across, across), (level - mid.y) * free, clamp(p.z, (og - 6.5) * free, (6.5 - 4 * og) * free)).add(mid);
      const x = p.dot(right), y = p.dot(up), z = clamp(p.dot(away), -PLOT_R * free, PLOT_R * free);
      const k = Math.min(1, free / (Math.hypot(x / PLOT_R, y / (y > 0 ? rise : fall)) || 1));
      return p.copy(mid).addScaledVector(right, x * k).addScaledVector(up, y * k).addScaledVector(away, z).lerp(flat, part);
    };
    // Erst fährt die Kamera heran, ab 30 m zoomt nur noch das Objektiv: Näher stünde sie beim Drehen in Hecke und Zimmern
    const reach = (dist, wide) => Math.max(dist * Math.sqrt(wide), 30);

    const draw = () => {
      for (const k in GONE) {
        const shade = GONE[k].value < 0.5;
        levels[k].visible = GONE[k].value < 1;
        if (casts[k][0].castShadow === shade) continue;
        casts[k].forEach((o) => { o.castShadow = shade; });
        renderer.shadowMap.needsUpdate = true;
      }
      const { dist } = fit(pitch), d = reach(dist, wide);
      camera.zoom = d / (dist * wide);
      camera.setViewOffset(W, H, -W * shift * wide, 0, W, H);
      camera.position.copy(bound(look, yaw, pitch, wide, inside, high)).addScaledVector(axes(yaw, pitch).away, d);
      camera.lookAt(look);
      renderer.render(scene, camera);
      stage.classList.add("is-live");
      stage.parentNode.classList.toggle("is-near", wideTo < 0.9);   // blendet am Rechner die Überschrift aus
    };

    const frame = (now) => {
      running = false;
      if (!visible || lost || document.hidden) { last = 0; return; }
      const dt = last ? clamp((now - last) / 1000, 0, 0.15) : 1 / 60;   // nach einer Pause weich anlaufen
      last = now;
      let moving = false;

      // Die ersten drei Sekunden unter rund 22 Bildern je Sekunde: gröber zeichnen und nicht von selbst weiterdrehen
      if (timed < 3) {
        timed += dt;
        frames++;
        if (timed >= 3 && timed / frames > 0.045) {
          weak = touched = true;
          lawn.forEach((l) => { l.visible = false; });
          resize();
        }
      }
      if (!touched && !from) {
        yawTo += dt * 0.11 * Math.min(1, LAP - yawTo + 0.05);
        touched = yawTo > LAP;
        moving = true;
      }
      U.uZeit.value += dt * 0.6;
      const k = reduce ? 1 : 1 - Math.pow(0.0015, dt);
      yaw += (yawTo - yaw) * k;
      pitch += (pitchTo - pitch) * k;
      if (Math.abs(apartTo - apart) > 0.0005) {
        apart += (apartTo - apart) * k;
        place();
        moving = true;
      }
      // Von steil oben läge das abgehobene Dach über den Zimmern: Es löst sich auf, sein Schatten auch
      // Im Stockwerk verschwindet alles, was darüber liegt
      const away = { og: floor === "eg", dach: floor || (apartTo && pitchTo > 0.6) };
      for (const n in GONE) {
        const g = GONE[n], to = away[n] ? 1 : 0;
        if (Math.abs(to - g.value) > 0.004) { g.value += (to - g.value) * k; moving = true; } else g.value = to;
      }
      for (const [x, y] of walk.values()) { go(x * dt * 0.55, y * dt * 0.55); moving = true; }
      const part = floor ? 1 : 0;
      if (Math.abs(part - inside) > 0.0004) { inside += (part - inside) * k; moving = true; } else inside = part;
      if (floor) high = Math.abs(FLOOR[floor] - high) < 0.002 ? FLOOR[floor] : high + (FLOOR[floor] - high) * k;
      if (Math.abs(yawTo - yaw) + Math.abs(pitchTo - pitch) > 0.0004) moving = true;
      wide = Math.abs(wideTo - wide) < 0.0004 ? wideTo : wide + (wideTo - wide) * k;
      look.lerp(bound(aim, yawTo, pitchTo, wideTo), k);
      if (wide !== wideTo || look.distanceTo(aim) > 0.004) moving = true;
      draw();
      if (moving) kick(); else last = 0;
    };
    function kick() {
      if (running || !visible) return;
      running = true;
      requestAnimationFrame(frame);
    }

    /* ---------- BEDIENUNG ---------- */
    let from = null;
    const turned = () => { touched = true; stage.classList.add("is-turned"); };   // blendet den Hinweis aus
    const turn = () => canvas.setAttribute("aria-valuenow", String(Math.round((((yawTo * 180) / Math.PI) % 360 + 360) % 360)));
    const tilt = (by) => { pitchTo = clamp(pitchTo + by, floor ? 0.5 : 0.12, floor ? 1.35 : 1.05); };   // im Stockwerk nie so flach, dass Wände alles verdecken, dafür fast bis zum Grundriss
    // Welche Stelle liegt dort? Bäume und Büsche zählen nicht, daneben gilt die Entfernung des Hauses
    const ray = new THREE.Raycaster();
    const under = (x, y) => {
      const r = canvas.getBoundingClientRect();
      ray.setFromCamera(new THREE.Vector2(((x - r.left) / r.width) * 2 - 1, 1 - ((y - r.top) / r.height) * 2), camera);
      const solid = Object.keys(levels).filter((k) => !(GONE[k]?.value > 0.5)).flatMap((k) => levels[k].children).filter((o) => !o.isInstancedMesh);
      return ray.intersectObjects(solid, false)[0]?.point || ray.ray.at(camera.position.distanceTo(look), new THREE.Vector3());
    };
    // by-fach größer. Mit Stelle: Sie liegt danach bei x, y im Fenster, die Mitte rückt entsprechend
    const zoom = (by, spot, x, y) => {
      turned();
      const { mid, dist } = fit(pitchTo), was = wideTo;
      bound(aim, yawTo, pitchTo, was);
      wideTo = clamp(was / by, NEAR, 1);
      if (spot) {
        const r = canvas.getBoundingClientRect(), d = reach(dist, wideTo), { away, right, up } = axes(yawTo, pitchTo);
        const size = (dist * wideTo * t * 2) / (d * r.height), h = (y - r.top - r.height / 2) * size;
        let rest = (spot.clone().sub(aim).dot(away) * wideTo) / was;
        if (floor) {   // so weit vor oder zurück, dass der Drehpunkt auf der Höhe des Stockwerks bleibt
          const level = mid.y + (FLOOR[floor] - mid.y) * loose(wideTo);
          rest = (spot.y - level + up.y * h * d) / Math.max(0.05, away.y + up.y * h);   // über dem Horizont liegt kein Boden mehr
        }
        aim.copy(spot).addScaledVector(away, -rest)
          .addScaledVector(right, (r.left + r.width * (0.5 + shift * wideTo) - x) * size * (d - rest))
          .addScaledVector(up, h * (d - rest));
      }
      limits();
      kick();
    };
    const limits = () => {
      nearer.setAttribute("aria-disabled", wideTo === NEAR);
      wider.setAttribute("aria-disabled", wideTo === 1);
    };
    // Weitergehen, gemessen in Bildhöhen: im Stockwerk über den Boden, sonst an der Fassade entlang
    const go = (x, y) => {
      turned();
      const { right, up } = axes(yawTo, pitchTo), size = 2 * t * fit(pitchTo).dist * wideTo;
      if (floor) up.setY(0).normalize();
      bound(aim.addScaledVector(right, x * size).addScaledVector(up, y * size), yawTo, pitchTo, wideTo);
      kick();
    };
    for (const b of pad.children) {
      const [x, y] = b.dataset.weg.split(" ").map(Number);
      b.addEventListener("pointerdown", (e) => {
        if (e.button) return;
        b.setPointerCapture(e.pointerId);
        go(x * 0.08, y * 0.08);   // auch kurzes Antippen bewegt etwas
        walk.set(e.pointerId, [x, y]);
      });
      b.addEventListener("lostpointercapture", (e) => { walk.delete(e.pointerId); });
      b.addEventListener("click", (e) => { if (!e.detail) go(x * 0.25, y * 0.25); });   // Tastatur
    }
    pad.addEventListener("contextmenu", (e) => e.preventDefault());   // langes Drücken am Handy
    const STEP = 1.5;
    nearer.addEventListener("click", () => zoom(STEP));
    wider.addEventListener("click", () => zoom(1 / STEP));
    canvas.addEventListener("dblclick", (e) => {   // holt die Stelle in die Mitte
      const r = canvas.getBoundingClientRect();
      zoom(2, under(e.clientX, e.clientY), r.left + r.width / 2, r.top + r.height / 2);
    });
    // Das Mausrad gehört der Seite. Erst wer das Haus angefasst hat, zoomt damit, bis die Maus es verlässt oder die Seite weiterscrollt.
    // Strg + Rad (Touchpad: zwei Finger) zoomt immer.
    let hot = false, held = 0, wheel = {};
    const live = () => stage.classList.contains("is-live");   // vorher steht das Standbild da
    canvas.addEventListener("pointerdown", (e) => { hot = e.pointerType !== "touch"; wheel = {}; });
    stage.addEventListener("pointerleave", () => { hot = false; });
    stage.addEventListener("wheel", (e) => {
      const d = e.deltaMode ? e.deltaY * 33 : e.deltaY, on = e.target === canvas;   // sonst über den Knöpfen
      if (!d || !live()) return;
      if (!e.ctrlKey) {
        if (!hot || !on) return;
        if (e.timeStamp > held && wideTo === (d > 0 ? 1 : NEAR)) { hot = d < 0; return; }   // Anschlag: weiter mit der Seite
      }
      e.preventDefault();
      e.stopPropagation();   // sonst scrollt Lenis mit
      const { clientX: x, clientY: y } = e;
      // Je Bewegung einmal suchen, sonst wandert die Stelle weg: erst neu, wenn das Bild wieder steht
      if (e.timeStamp > held + 1000 || wheel.x !== x || wheel.y !== y || wheel.page !== window.scrollY) wheel = { x, y, page: window.scrollY, spot: on && under(x, y) };
      held = e.timeStamp + 250;
      zoom(Math.exp(e.ctrlKey ? clamp(-d, -30, 30) * 0.01 : clamp(-d, -200, 200) * 0.0022), wheel.spot, x, y);
    }, { passive: false });
    let scale = 1, grip;   // Safari am Mac meldet zwei Finger auf dem Touchpad so
    stage.addEventListener("gesturestart", (e) => {
      if (!live() || big()) return;
      e.preventDefault();
      scale = 1;
      grip = under(e.clientX, e.clientY);
    });
    stage.addEventListener("gesturechange", (e) => {
      if (!live() || big()) return;
      e.preventDefault();
      if (!spots.size) zoom(e.scale / scale, grip, e.clientX, e.clientY);
      scale = e.scale;
    });

    // Wer die ganze Seite vergrößert hat, braucht zwei Finger, um sie wieder zu verkleinern
    const view = window.visualViewport, big = () => view?.scale > 1.01;
    view?.addEventListener("resize", () => { canvas.style.touchAction = big() ? "pan-y pinch-zoom" : ""; });
    const spots = new Map();   // Finger auf dem Haus
    let pinch;
    const span = () => { const [a, b] = [...spots.values()]; return b && { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) || 1 }; };
    for (const type of ["touchstart", "touchmove"]) canvas.addEventListener(type, (e) => { if (e.touches.length > 1 && e.cancelable && !big()) e.preventDefault(); }, { passive: false });   // sonst scrollt die Seite dabei mit
    // Das Menü der rechten Maustaste stört beim Verschieben, auch wenn man sie erst neben dem Haus loslässt
    let quiet = 0;
    window.addEventListener("contextmenu", (e) => { if (e.timeStamp < quiet || (e.target === canvas && wideTo < 1)) e.preventDefault(); });
    canvas.addEventListener("pointerdown", (e) => {
      const grab = (e.button === 2 || e.shiftKey) && wideTo < 1;   // rechte Maustaste oder Umschalt: verschieben statt drehen
      if (e.button && !grab) return;
      if (e.pointerType === "touch" && !big()) {
        spots.set(e.pointerId, { x: e.clientX, y: e.clientY });
        const two = span();
        if (two) { from = null; pinch = under(two.x, two.y); }
      }
      if (from || spots.size > 1) return;
      from = { id: e.pointerId, x: e.clientX, y: e.clientY, turns: e.pointerType !== "touch", spot: grab && under(e.clientX, e.clientY) };
      if (from.turns) touched = true;
      canvas.setPointerCapture(e.pointerId);
      stage.classList.add("is-held");
    });
    canvas.addEventListener("pointermove", (e) => {
      if (spots.has(e.pointerId)) {
        const was = span();
        spots.set(e.pointerId, { x: e.clientX, y: e.clientY });
        const two = span();
        if (two) { zoom(two.d / was.d, pinch, two.x, two.y); return; }
      }
      if (from?.id !== e.pointerId) return;
      if (from.spot) { zoom(1, from.spot, e.clientX, e.clientY); return; }
      if (!from.turns) {   // ein Finger dreht erst, wenn er waagerecht zieht, sonst will er nur weiterscrollen
        const across = Math.abs(e.clientX - from.x);
        if (across < 8 || across < Math.abs(e.clientY - from.y)) return;
        from.turns = true;
      }
      turned();
      const calm = Math.sqrt(wideTo);   // aus der Nähe feiner
      yawTo -= (e.clientX - from.x) * (e.pointerType === "touch" ? 0.011 : 0.007) * calm;
      // Mit dem Finger bleibt die Senkrechte zum Scrollen der Seite frei.
      if (e.pointerType !== "touch") tilt((e.clientY - from.y) * 0.005 * calm);
      from.x = e.clientX; from.y = e.clientY;
      kick();
    });
    const drop = (e) => {
      spots.delete(e.pointerId);
      const two = span(), [rest] = spots;
      if (two) { pinch = under(two.x, two.y); return; }   // von dreien bleiben zwei
      if (rest) { from = { id: rest[0], ...rest[1], turns: false }; return; }   // der letzte Finger dreht weiter
      if (from && from.id !== e.pointerId) return;
      if (from?.spot) quiet = e.timeStamp + 100;
      from = null;
      stage.classList.remove("is-held");
      turn();
      kick();
    };
    canvas.addEventListener("pointerup", drop);
    canvas.addEventListener("pointercancel", drop);
    canvas.addEventListener("keydown", (e) => {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const by = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key], size = { "+": STEP, "-": 1 / STEP }[e.key];
      if (!by && !size) return;
      e.preventDefault();
      wheel = {};
      if (size) { zoom(size); return; }
      if (e.shiftKey) { go(by[0] * 0.25, by[1] * 0.25); return; }
      turned();
      yawTo += by[0] * 0.26;
      tilt(by[1] * 0.12);
      turn();
      kick();
    });
    time.addEventListener("input", () => { setHour(hour()); kick(); });
    views.addEventListener("click", (e) => {
      const b = e.target.closest("button"), to = b?.dataset.ansicht;
      if (!to) return;
      apartTo = to === "zu" ? 0 : 1;
      if (FLOOR[to]) {
        turned();
        if (!floor) {   // von einem Stockwerk ins andere bleibt man an derselben Stelle
          pitchTo = Math.max(pitchTo, 0.9);
          aim.set(0.9, 0, -0.8);
          wideTo = Math.max(12, 18 / camera.aspect) / (2 * t * fit(pitchTo, 0).dist);   // 12 m hoch und 18 m breit, so füllt das Stockwerk die Bühne
          if (!inside) high = FLOOR[to];
        }
        floor = to;
      } else {
        if (floor || to === "zu") pitchTo = 0.42;
        floor = null;
        wideTo = 1;
      }
      wheel = {};
      for (const o of views.children) o.setAttribute("aria-pressed", o === b);
      limits();
      kick();
    });

    canvas.addEventListener("webglcontextlost", (e) => {
      e.preventDefault();
      lost = true;
      stage.classList.remove("is-live");
      stage.parentNode.classList.remove("is-near");
      controls.classList.remove("is-live");
    });
    canvas.addEventListener("webglcontextrestored", async () => {   // auf der Grafikkarte ist alles weg
      await prepare();
      if (renderer.getContext().isContextLost()) return;
      lost = false;
      place();
      setHour(hour());
      controls.classList.add("is-live");
      kick();
    });

    // Am Handy läge der WhatsApp-Knopf über Regler und Zoom: Er weicht (.on-haus in style.css)
    const low = new Set();
    let zone;
    const watch = () => {
      zone?.disconnect();
      zone = new IntersectionObserver((entries) => {
        entries.forEach((e) => low[e.isIntersecting ? "add" : "delete"](e.target));
        document.body.classList.toggle("on-haus", low.size > 0);
      }, { rootMargin: `${90 - window.innerHeight}px 0px 0px` });
      zone.observe(controls);
      zone.observe(nearer.parentNode);
    };

    /* ---------- START ---------- */
    const upload = async () => {
      reflect();
      await breathe();
      for (const t of [...cloth, leafMap, ...MAPS.map((u) => U[u].value)]) { renderer.initTexture(t); await breathe(); }
      // Shader im Hintergrund übersetzen, sonst steht die Seite beim ersten Bild. Firefox kann das nicht: dort einzeln, mit Pausen.
      const meshes = [], parallel = renderer.extensions.has("KHR_parallel_shader_compile");
      scene.traverse((o) => { if (o.isMesh) meshes.push(o); });
      const warm = async (o) => {
        renderer.compile(o, camera, scene);
        if (!parallel) renderer.info.programs.forEach((p) => p.getUniforms());
        await breathe();
      };
      renderer.setRenderTarget(new THREE.WebGLRenderTarget(1, 1));
      for (const o of meshes) if (o.castShadow) {
        const m = o.material;
        o.material = o.customDepthMaterial;
        await warm(o);
        o.material = m;
      }
      renderer.setRenderTarget(null);
      for (const o of meshes) await warm(o);
      // Selten meldet Edge nie, dass es fertig ist: Geht 4 s lang nichts voran, trotzdem zeichnen
      for (let left = -1, since = 0; parallel;) {
        const n = renderer.info.programs.filter((p) => !p.isReady()).length;
        if (n !== left) { left = n; since = performance.now(); }
        if (!n || performance.now() - since > 4000) break;
        await new Promise((ok) => setTimeout(ok, 30));
      }
    };
    let job = Promise.resolve();
    const prepare = () => (job = job.then(upload, upload));   // nie zwei zugleich, warm() tauscht Materialien
    place();
    setHour(parseFloat(time.defaultValue));
    await prepare();
    if (!lost) {
      resize();
      draw();   // das erste Bild schon jetzt, beim Hinscrollen soll nichts mehr umspringen
      controls.classList.add("is-live");
    }
    watch();
    window.addEventListener("resize", watch);
    turn();
    new ResizeObserver(resize).observe(stage);
    const sharp = () => window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`).addEventListener("change", () => { resize(); sharp(); }, { once: true });
    sharp();   // auf einen Bildschirm mit anderer Pixeldichte gezogen
    new IntersectionObserver((entries) => { visible = entries.pop().isIntersecting; kick(); }).observe(stage);
    document.addEventListener("visibilitychange", () => { last = 0; kick(); });
  }
})();
