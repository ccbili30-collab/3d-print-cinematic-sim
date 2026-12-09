import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { execSync } from 'node:child_process';

const ROOT = '/Users/bytedance/.gemini/antigravity/scratch/3d-print-cinematic-sim';
const OUT = path.join(ROOT, 'dist-offline');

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

execSync('npx tsc --noEmit && npx vite build --config vite.offline.config.ts', { cwd: ROOT, stdio: 'inherit' });

const css = fs.readFileSync(path.join(OUT, 'assets/style.css'), 'utf8');
const appJs = fs.readFileSync(path.join(OUT, 'assets/app.js'), 'utf8').replace(/<\/script>/gi, '<\\/script>');
const bgmB64 = fs.readFileSync(path.join(ROOT, 'public/assets/bgm.mp3')).toString('base64');
const eggB64 = fs.readFileSync(path.join(ROOT, 'public/assets/temple_snow_egg.jpg')).toString('base64');

const gzMap = {};
for (const file of ACTIVE_MODELS) {
  const raw = fs.readFileSync(path.join(ROOT, 'public/models', file));
  gzMap[file] = zlib.gzipSync(raw, { level: 9 }).toString('base64');
}

const singleHtml = `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover" />
    <title>指尖3D打印工坊：中国古建逐层奇观</title>
    <style>${css}</style>
  </head>
  <body>
    <div id="root"></div>
    <script>window.__BGM_DATA_URI="data:audio/mpeg;base64,${bgmB64}";window.__EGG_PHOTO_URI="data:image/jpeg;base64,${eggB64}";window.__MODELS_GZ=${JSON.stringify(gzMap)};</script>
    <script>${appJs}</script>
  </body>
</html>
`;

const singlePath = path.join(ROOT, '指尖3D打印工坊-单文件版.html');
fs.writeFileSync(singlePath, singleHtml);

// Also place standalone index.html in dist-offline (removing assets/ folder so ZIP is even cleaner)
fs.writeFileSync(path.join(OUT, 'index.html'), singleHtml);
fs.rmSync(path.join(OUT, 'assets'), { recursive: true, force: true });

// Keep metadata.jsonl
const meta = {
  name: '指尖3D打印工坊：中国古建逐层奇观',
  description:
    '还原3D打印延时摄影的微观美学，把天坛祈年殿、故宫太和殿、黄鹤楼、万里长城、苏州园林、陆家嘴、鸟巢与奶龙搬上你的指尖热床。拖动画面即可自由环绕观察，拖动进度条逐层拆解真实的3D Gyroid内部填充结构；支持切换PLA、双色丝绸、琥珀树脂、玉石四种耗材与X光透视拆解、波纹生长，更可切换8条电影级运镜轨道或亲手绘制1:1专属镜头路线。',
};
fs.writeFileSync(path.join(OUT, 'metadata.jsonl'), JSON.stringify(meta) + '\n');

const mb = (fs.statSync(singlePath).size / (1024 * 1024)).toFixed(2);
console.log(`Built single-file HTML: ${singlePath} (${mb} MB)`);
