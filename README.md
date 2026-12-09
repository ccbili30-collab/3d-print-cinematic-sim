# 指尖3D打印工坊：中国古建逐层奇观

Three.js + React + TypeScript 的 3D 打印延时摄影风格展示：逐层生长、4 种耗材、X 光透视、8 条运镜 + 手绘轨道、天坛落雪彩蛋、用户上传 3MF/STL/GLB/OBJ、刚体物理与脆弱处掰断。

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
