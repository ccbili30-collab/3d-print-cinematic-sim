export interface ModelPart {
  url: string;
  offset: [number, number, number];
  scale: number;
  rotationY?: number;
}

export interface ModelConfig {
  id: string;
  name: string;
  parts: ModelPart[];
  /** Fit size on the 6×6 build plate */
  width: number;
  maxHeight: number;
}

export const MODELS: ModelConfig[] = [
  {
    id: 'temple',
    name: '天坛祈年殿',
    parts: [{ url: '/models/temple.glb', offset: [0, 0, 0], scale: 1 }],
    width: 4.6,
    maxHeight: 3.8,
  },
  {
    id: 'taihedian',
    name: '故宫太和殿',
    parts: [{ url: '/models/taihedian.glb', offset: [0, 0, 0], scale: 1, rotationY: 0.28 }],
    width: 4.7,
    maxHeight: 3.4,
  },
  {
    id: 'huanghelou',
    name: '黄鹤楼',
    parts: [{ url: '/models/huanghelou.glb', offset: [0, 0, 0], scale: 1, rotationY: 0.25 }],
    width: 3.8,
    maxHeight: 4.1,
  },
  {
    id: 'greatwall',
    name: '万里长城',
    parts: [{ url: '/models/greatwall.glb', offset: [0, 0, 0], scale: 1, rotationY: 0.22 }],
    width: 4.8,
    maxHeight: 3.0,
  },
  {
    id: 'suzhou',
    name: '苏州园林',
    parts: [{ url: '/models/suzhou.glb', offset: [0, 0, 0], scale: 1, rotationY: 0.30 }],
    width: 4.6,
    maxHeight: 2.8,
  },
  {
    id: 'lujiazui',
    name: '陆家嘴',
    parts: [
      { url: '/models/shanghai-tower.detail.glb', offset: [-1.15, 0, -0.55], scale: 1.592, rotationY: 0.4 },
      { url: '/models/shanghai-world-financial-center.detail.glb', offset: [1.05, 0, -0.65], scale: 0.597, rotationY: 0.2 },
      { url: '/models/shanghai-jin-mao-tower.detail.glb', offset: [0.15, 0, 1.25], scale: 1.446, rotationY: -0.25 },
    ],
    width: 4.5,
    maxHeight: 4.0,
  },
  {
    id: 'birdsnest',
    name: '鸟巢',
    parts: [{ url: '/models/beijing-national-stadium.detail.glb', offset: [0, 0, 0], scale: 1, rotationY: 0.35 }],
    width: 4.7,
    maxHeight: 1.8,
  },
  {
    id: 'nailong',
    name: '奶龙',
    parts: [{ url: '/models/nailong.glb', offset: [0, 0, 0], scale: 1 }],
    width: 3.4,
    maxHeight: 3.6,
  },
];
