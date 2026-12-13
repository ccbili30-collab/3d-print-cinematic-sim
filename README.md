# 指尖3D打印工坊：中国古建逐层奇观

Three.js + React + TypeScript 的 3D 打印延时摄影风格展示：逐层生长、4 种耗材、X 光透视、8 条运镜 + 手绘轨道、天坛落雪彩蛋、用户上传 3MF/STL/GLB/OBJ、刚体物理与脆弱处掰断。

**在线演示：** https://ccbili30-collab.github.io/3d-print-cinematic-sim/ （由 `gh-pages` 分支托管的单文件构建）

## 开发
```bash
npm install
npm run dev        # http://localhost:5173
```

## 打包离线单文件（file:// 可直接打开，约 8 MB）
```bash
node tools/pack_singlefile.mjs
# 产物：指尖3D打印工坊-单文件版.html、dist-offline/（index.html + metadata.jsonl）
```

## 目录
- `src/engine/` 渲染、材质、运镜、物理（PhysicsLab / PhysicsGeometry）
- `public/models/` 内置 GLB 模型；`public/assets/` 配乐与彩蛋图
- `tools/` Blender 建模脚本与打包脚本

## 许可
- 源码、Blender 建模脚本及脚本生成的 GLB 模型按 [MIT](LICENSE) 许可授权。
- 以下第三方素材**不在** MIT 许可范围内，版权归原作者所有，此处仅作演示引用：
  - `public/assets/bgm.mp3` —— 背景音乐，提取自 Bilibili 视频（文件元数据含 "Packed by Bilibili XCoder"），原作者与出处待补充
  - `public/assets/temple_snow_egg.jpg` —— 天坛落雪彩蛋图，来源待补充
- 离线单文件 HTML 与提交 ZIP 内嵌了上述两个素材，同样受此限制；如需商用或再分发，请先自行替换这两个文件。
- 相关素材的权利人如有异议，请提 issue，我们会及时移除。
