import * as THREE from 'three';

/**
 * Lighting & set modeled on the reference film:
 *  - one warm (~3400K) key light, low and from the side, hard-ish soft shadows raking across the plate
 *  - nearly no fill, background falls off to pure black
 *  - a faint cool kicker from behind just to separate silhouettes from the black
 *  - Bambu textured PEI plate: warm dark gray with dense gold glitter, sitting on the white A1 bed
 */

export interface LightRig {
  key: THREE.SpotLight;
  rim: THREE.SpotLight;
  hemi: THREE.HemisphereLight;
  setKeyAngles: (azimuthDeg: number, elevationDeg: number) => void;
  setKeyIntensity: (k: number) => void;
}

export interface StageRig {
  updateSnow: (factor: number, dt: number, elapsed: number) => void;
}

function makePeiTextures(): { map: THREE.CanvasTexture; orm: THREE.CanvasTexture } {
  const S = 1024;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const g = c.getContext('2d')!;
  const o = document.createElement('canvas');
  o.width = S;
  o.height = S;
  const og = o.getContext('2d')!;

  // Base: warm dark gray powder coat
  g.fillStyle = '#3f3b37';
  g.fillRect(0, 0, S, S);
  // ORM: R unused, G roughness, B metalness
  og.fillStyle = 'rgb(0,200,25)';
  og.fillRect(0, 0, S, S);

  const img = g.getImageData(0, 0, S, S);
  const orm = og.getImageData(0, 0, S, S);
  const d = img.data;
  const od = orm.data;
  let seed = 1337;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  for (let i = 0; i < S * S; i++) {
    const p = i * 4;
    // fine powder grain
    const n = (rnd() - 0.5) * 12;
    d[p] += n;
    d[p + 1] += n * 0.95;
    d[p + 2] += n * 0.85;
    // glitter flakes
    const r = rnd();
    if (r > 0.955) {
      const gold = rnd() > 0.3;
      const b = 150 + rnd() * 105;
      d[p] = gold ? b : b * 0.95;
      d[p + 1] = gold ? b * 0.8 : b * 0.93;
      d[p + 2] = gold ? b * 0.5 : b * 0.9;
      od[p + 1] = 70;
      od[p + 2] = 230;
    }
  }
  g.putImageData(img, 0, 0);
  og.putImageData(orm, 0, 0);

  const map = new THREE.CanvasTexture(c);
  map.colorSpace = THREE.SRGBColorSpace;
  const ormT = new THREE.CanvasTexture(o);
  for (const t of [map, ormT]) {
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(6, 6);
    t.anisotropy = 16;
  }
  return { map, orm: ormT };
}

function makeBokehTexture(): THREE.CanvasTexture {
  const S = 256;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const g = c.getContext('2d')!;
  const half = S * 0.5;
  const grad = g.createRadialGradient(half, half, 0, half, half, half);
  grad.addColorStop(0.0, 'rgba(255, 244, 224, 0.95)');
  grad.addColorStop(0.35, 'rgba(255, 214, 162, 0.65)');
  grad.addColorStop(0.72, 'rgba(255, 176, 108, 0.24)');
  grad.addColorStop(0.88, 'rgba(255, 162, 92, 0.08)');
  grad.addColorStop(1.0, 'rgba(255, 140, 68, 0.0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, S, S);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeSnowTexture(): THREE.CanvasTexture {
  const S = 64;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  grad.addColorStop(0.0, 'rgba(255,255,255,1.0)');
  grad.addColorStop(0.42, 'rgba(248,252,255,0.92)');
  grad.addColorStop(0.72, 'rgba(185,205,228,0.38)');
  grad.addColorStop(1.0, 'rgba(185,205,228,0.0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, S, S);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeSnowGroundTextures(): { map: THREE.CanvasTexture; bump: THREE.CanvasTexture } {
  const S = 512;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const g = c.getContext('2d')!;
  const b = document.createElement('canvas');
  b.width = S;
  b.height = S;
  const bg = b.getContext('2d')!;
  const img = g.createImageData(S, S);
  const bimg = bg.createImageData(S, S);
  const d = img.data;
  const bd = bimg.data;
  let seed = 4242;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const i = (y * S + x) * 4;
      const u = (x / S) * Math.PI * 2;
      const v = (y / S) * Math.PI * 2;
      // soft wind-sculpted sastrugi snow ripples + subtle micro-sparkle
      const ripple =
        Math.sin(u * 3 + Math.sin(v * 2) * 0.9) * 0.5 +
        Math.cos(v * 5 - u * 2) * 0.3 +
        Math.sin(u * 11 + v * 7) * 0.2;
      const sparkle = rnd() > 0.985 ? 18 : (rnd() - 0.5) * 6;
      const base = 236 + ripple * 7 + sparkle;
      d[i] = Math.min(255, Math.max(210, base * 0.97));
      d[i + 1] = Math.min(255, Math.max(215, base * 0.99));
      d[i + 2] = Math.min(255, Math.max(222, base * 1.02));
      d[i + 3] = 255;
      const bv = Math.min(255, Math.max(0, 128 + ripple * 48 + (rnd() - 0.5) * 18));
      bd[i] = bd[i + 1] = bd[i + 2] = bv;
      bd[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  bg.putImageData(bimg, 0, 0);
  const map = new THREE.CanvasTexture(c);
  map.colorSpace = THREE.SRGBColorSpace;
  const bump = new THREE.CanvasTexture(b);
  for (const t of [map, bump]) {
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(22, 22);
    t.anisotropy = 8;
  }
  return { map, bump };
}

export function buildStage(scene: THREE.Scene): StageRig {
  // Textured PEI plate (top surface exactly at y = 0)
  const { map, orm } = makePeiTextures();
  const pei = new THREE.Mesh(
    new THREE.BoxGeometry(6, 0.03, 6),
    new THREE.MeshStandardMaterial({
      map,
      roughnessMap: orm,
      metalnessMap: orm,
      roughness: 1,
      metalness: 1,
      envMapIntensity: 0.5,
      polygonOffset: true,
      polygonOffsetFactor: 2,
      polygonOffsetUnits: 2,
    })
  );
  pei.position.y = -0.02; // top at y = -0.005 so model bottom at y = 0 never Z-fights with PEI plate
  pei.receiveShadow = true;
  scene.add(pei);

  // White Bambu A1 heatbed carrier underneath
  const bodyMat = new THREE.MeshStandardMaterial({ color: 0xd8d9db, roughness: 0.55, metalness: 0 });
  const body = new THREE.Mesh(new THREE.BoxGeometry(6.5, 0.22, 6.7), bodyMat);
  body.position.y = -0.03 - 0.11 - 0.004;
  body.receiveShadow = true;
  body.castShadow = true;
  scene.add(body);

  // Dark desk the printer stands on (falls off to black outside the key light)
  const deskMat = new THREE.MeshStandardMaterial({ color: 0x2a1e14, roughness: 0.8, metalness: 0 });
  const desk = new THREE.Mesh(new THREE.PlaneGeometry(80, 80), deskMat);
  desk.rotation.x = -Math.PI / 2;
  desk.position.y = -0.9;
  desk.receiveShadow = true;
  scene.add(desk);

  // Subtle far-background warm studio bokeh practical light orbs
  const bokehTex = makeBokehTexture();
  const bokehSpecs: Array<{ pos: [number, number, number]; scale: number; color: number; opacity: number }> = [
    { pos: [-11.5, 5.2, -20.0], scale: 7.5, color: 0xffb86c, opacity: 0.13 },
    { pos: [12.5, 3.6, -22.5], scale: 9.0, color: 0xff9d5c, opacity: 0.10 },
    { pos: [-2.2, 8.8, -25.0], scale: 6.2, color: 0xffe0b5, opacity: 0.08 },
  ];
  const bokehSprites: Array<{ mat: THREE.SpriteMaterial; base: number }> = [];
  for (const b of bokehSpecs) {
    const mat = new THREE.SpriteMaterial({
      map: bokehTex,
      color: b.color,
      transparent: true,
      opacity: b.opacity,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const sprite = new THREE.Sprite(mat);
    sprite.position.set(b.pos[0], b.pos[1], b.pos[2]);
    sprite.scale.set(b.scale, b.scale, 1);
    scene.add(sprite);
    bokehSprites.push({ mat, base: b.opacity });
  }

  // Endless realistic rolling snowfield terrain (circular disc so zero straight horizon corners ever appear)
  const snowGroundGeo = new THREE.CircleGeometry(150, 72);
  snowGroundGeo.rotateX(-Math.PI / 2);
  const sgPos = snowGroundGeo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < sgPos.count; i++) {
    const x = sgPos.getX(i);
    const z = sgPos.getZ(i);
    const r = Math.hypot(x, z);
    const blend = THREE.MathUtils.smoothstep(r, 3.0, 14.0);
    const drift =
      (Math.sin(x * 0.14 + z * 0.09) * 0.7 +
        Math.cos(z * 0.17 - x * 0.08) * 0.55 +
        Math.sin((x + z) * 0.055) * 1.1) *
      blend;
    sgPos.setY(i, Math.max(0.0, drift * 0.45) - 0.008);
  }
  snowGroundGeo.computeVertexNormals();
  const { map: snowMap, bump: snowBump } = makeSnowGroundTextures();
  const snowGroundMat = new THREE.MeshStandardMaterial({
    map: snowMap,
    bumpMap: snowBump,
    bumpScale: 0.07,
    color: 0xf4f8fc,
    roughness: 0.82,
    metalness: 0.0,
    envMapIntensity: 0.3,
  });
  const snowGround = new THREE.Mesh(snowGroundGeo, snowGroundMat);
  snowGround.position.y = -0.35;
  snowGround.receiveShadow = true;
  snowGround.visible = false;
  scene.add(snowGround);

  // Winter falling snow particles (3 depth layers: crisp flakes + soft flurries + misty wind)
  const snowTex = makeSnowTexture();
  const makeSnowLayer = (count: number, size: number, speedMin: number, speedMax: number, opacity: number, spread = 20) => {
    const pos = new Float32Array(count * 3);
    const spd = new Float32Array(count);
    const ph = new Float32Array(count);
    let seed = count * 997 + 42;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let i = 0; i < count; i++) {
      pos[i * 3] = (rnd() - 0.5) * spread;
      pos[i * 3 + 1] = rnd() * 14 - 1;
      pos[i * 3 + 2] = (rnd() - 0.5) * spread;
      spd[i] = speedMin + rnd() * (speedMax - speedMin);
      ph[i] = rnd() * Math.PI * 2;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const mat = new THREE.PointsMaterial({
      map: snowTex,
      color: 0xffffff,
      size,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      sizeAttenuation: true,
    });
    const pts = new THREE.Points(geo, mat);
    pts.visible = false;
    pts.frustumCulled = false;
    scene.add(pts);
    return { pts, geo, mat, pos, spd, ph, count, baseOpacity: opacity, spread };
  };

  const snowFine = makeSnowLayer(1100, 0.12, 0.65, 1.35, 0.94, 20);
  const snowSoft = makeSnowLayer(520, 0.25, 0.42, 0.95, 0.68, 22);
  const snowFar = makeSnowLayer(650, 0.34, 0.3, 0.7, 0.42, 42);
  const darkDesk = new THREE.Color(0x2a1e14);
  const snowDesk = new THREE.Color(0xe8eef4);
  const darkBg = new THREE.Color(0x000000);
  const snowBg = new THREE.Color(0xedf2f7);
  const fog = new THREE.FogExp2(0xedf2f7, 0);

  return {
    updateSnow(factor: number, dt: number, elapsed: number) {
      const f = THREE.MathUtils.clamp(factor, 0, 1);
      const sf = f * f * (3 - 2 * f); // smoothstep for organic reveal
      if (scene.background instanceof THREE.Color) {
        scene.background.copy(darkBg).lerp(snowBg, sf);
      }
      if (sf > 0.005) {
        fog.density = 0.024 * sf;
        scene.fog = fog;
      } else if (scene.fog) {
        scene.fog = null;
      }
      // Hide dark desk immediately as snow arrives (prevents dark square silhouette in white fog!)
      // and submerge PEI plate + printer bed cleanly beneath the endless snowfield
      pei.position.y = -0.02 - sf * 0.6;
      body.position.y = -0.03 - 0.11 - 0.004 - sf * 0.6;
      pei.visible = sf < 0.35;
      body.visible = sf < 0.35;
      body.castShadow = sf < 0.1;
      desk.visible = sf < 0.04;
      deskMat.color.copy(darkDesk).lerp(snowDesk, sf);

      // Endless snowfield rises smoothly to embrace the temple base at y = 0
      snowGround.visible = sf > 0.02;
      snowGround.position.y = THREE.MathUtils.lerp(-0.28, 0.0, sf);

      for (const b of bokehSprites) {
        b.mat.opacity = b.base * (1 - sf);
      }
      const active = sf > 0.005;
      for (const layer of [snowFine, snowSoft, snowFar]) {
        layer.pts.visible = active;
        layer.mat.opacity = layer.baseOpacity * sf;
        if (!active) continue;
        const p = layer.pos;
        const half = layer.spread * 0.5;
        for (let i = 0; i < layer.count; i++) {
          const k = i * 3;
          p[k + 1] -= layer.spd[i] * dt;
          // Gentle diagonal winter breeze + turbulence
          p[k] += (0.28 + Math.sin(elapsed * 0.85 + layer.ph[i]) * 0.24) * dt;
          p[k + 2] += (0.12 + Math.cos(elapsed * 0.7 + layer.ph[i] * 1.3) * 0.18) * dt;
          if (p[k + 1] < -1.0) p[k + 1] += 14.0;
          if (p[k] > half) p[k] -= layer.spread;
          else if (p[k] < -half) p[k] += layer.spread;
          if (p[k + 2] > half) p[k + 2] -= layer.spread;
          else if (p[k + 2] < -half) p[k + 2] += layer.spread;
        }
        (layer.geo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
      }
    },
  };
}

export function buildLights(scene: THREE.Scene): LightRig {
  // Warm desk/bed bounce fill so dark crevices have rich warm-dark depth instead of crushed black
  const hemi = new THREE.HemisphereLight(0xa9b4c4, 0x4a2f1a, 0.24);
  scene.add(hemi);

  const bounce = new THREE.PointLight(0xffb470, 1.8, 12, 2);
  bounce.position.set(2.2, 0.35, 2.4);
  scene.add(bounce);

  const key = new THREE.SpotLight(0xffcd96, 420, 0, 0.52, 0.85, 2);
  key.castShadow = true;
  key.shadow.mapSize.set(4096, 4096);
  key.shadow.bias = -0.00025;
  key.shadow.normalBias = 0.022;
  key.shadow.radius = 2.5;
  key.shadow.camera.near = 2;
  key.shadow.camera.far = 30;
  key.target.position.set(0, 0.8, 0);
  scene.add(key);
  scene.add(key.target);

  const rim = new THREE.SpotLight(0xd6e2ff, 70, 0, 0.6, 1.0, 2);
  rim.target.position.set(0, 1.2, 0);
  scene.add(rim);
  scene.add(rim.target);

  const R = 10;
  const setKeyAngles = (az: number, el: number) => {
    const a = THREE.MathUtils.degToRad(az);
    const e = THREE.MathUtils.degToRad(el);
    key.position.set(Math.cos(e) * Math.sin(a) * R, Math.sin(e) * R + 0.8, Math.cos(e) * Math.cos(a) * R);
    // Kicker sits opposite and higher
    const ra = a + Math.PI * 0.9;
    rim.position.set(Math.sin(ra) * 9, 6.5, Math.cos(ra) * 9);
  };
  setKeyAngles(55, 32);

  return {
    key,
    rim,
    hemi,
    setKeyAngles,
    setKeyIntensity: (k: number) => {
      key.intensity = 420 * k;
    },
  };
}

/** Very subtle studio reflection environment so silk PLA gets a believable sheen. */
export function buildEnvironment(renderer: THREE.WebGLRenderer): THREE.Texture {
  const pmrem = new THREE.PMREMGenerator(renderer);
  const env = new THREE.Scene();
  env.background = new THREE.Color(0x000000);
  const box = new THREE.Mesh(
    new THREE.PlaneGeometry(8, 5),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(3.0, 2.4, 1.7), side: THREE.DoubleSide })
  );
  box.position.set(7, 5, 5);
  box.lookAt(0, 0, 0);
  env.add(box);
  const strip = new THREE.Mesh(
    new THREE.PlaneGeometry(2, 8),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(0.5, 0.6, 0.8), side: THREE.DoubleSide })
  );
  strip.position.set(-8, 4, -5);
  strip.lookAt(0, 0, 0);
  env.add(strip);
  const tex = pmrem.fromScene(env, 0.04).texture;
  pmrem.dispose();
  return tex;
}
