import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

const ROOT = '/Users/bytedance/.gemini/antigravity/scratch/3d-print-cinematic-sim';
const OUT = path.join(ROOT, 'dist-offline');
const ASSETS = path.join(OUT, 'assets');

const ACTIVE_MODELS = [
  'temple.glb',
  'taihedian.glb',
  'huanghelou.glb',
  'greatwall.glb',
  'suzhou.glb',
  'shanghai-tower.detail.glb',
  'shanghai-world-financial-center.detail.glb',
  'shanghai-jin-mao-tower.detail.glb',
  'beijing-national-stadium.detail.glb',
  'nailong.glb',
];

console.log('1. Type-checking & building offline IIFE bundle...');
execSync('npx tsc --noEmit && npx vite build --config vite.offline.config.ts', { cwd: ROOT, stdio: 'inherit' });

console.log('2. Packing 10 active GLB models into assets/models.js (zero-CORS file:// compatible)...');
const map = {};
for (const file of ACTIVE_MODELS) {
  const buf = fs.readFileSync(path.join(ROOT, 'public/models', file));
  map[file] = buf.toString('base64');
}
fs.writeFileSync(path.join(ASSETS, 'models.js'), `window.__MODELS_B64=${JSON.stringify(map)};\n`);

console.log('3. Copying compressed BGM...');
fs.copyFileSync(path.join(ROOT, 'public/assets/bgm.mp3'), path.join(ASSETS, 'bgm.mp3'));

console.log('4. Writing pure offline index.html...');
const html = `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover" />
    <title>指尖3D打印工坊：中国古建逐层奇观</title>
    <link rel="stylesheet" href="./assets/style.css" />
  </head>
  <body>
    <div id="root"></div>
    <script src="./assets/models.js"></script>
    <script src="./assets/app.js"></script>
  </body>
</html>
`;
fs.writeFileSync(path.join(OUT, 'index.html'), html);

console.log('5. Writing metadata.jsonl...');
const meta = {
  name: '指尖3D打印工坊：中国古建逐层奇观',
  description:
    '还原3D打印延时摄影的微观美学，把天坛祈年殿、故宫太和殿、黄鹤楼、万里长城、苏州园林、陆家嘴、鸟巢与奶龙搬上你的指尖热床。拖动画面即可自由环绕观察，拖动进度条逐层拆解真实的3D Gyroid内部填充结构；支持切换PLA、双色丝绸、琥珀树脂、玉石四种耗材与X光透视拆解、波纹生长，更可切换8条电影级运镜轨道或亲手绘制1:1专属镜头路线。',
};
if (meta.name.length > 40) throw new Error(`name too long: ${meta.name.length}`);
if (meta.description.length > 300) throw new Error(`description too long: ${meta.description.length}`);
fs.writeFileSync(path.join(OUT, 'metadata.jsonl'), JSON.stringify(meta) + '\n');

console.log('Stage ready at:', OUT);
