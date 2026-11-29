/**
 * Stable dimension registry (WP2 T02-10, design §4.3.1). The registry is the
 * shared contract between code and schema so different agents cannot invent
 * different keys for the same preference. Only registered keys may enter the
 * current profile; project facts never become profile dimensions.
 */
const profileDimensionFamilies = [
  'identity',
  'communication',
  'engineering',
  'interests',
  'personal',
] as const;
type ProfileDimensionFamily = (typeof profileDimensionFamilies)[number];

export interface ProfileDimension {
  key: string;
  family: ProfileDimensionFamily;
  description: string;
}

export const profileDimensionRegistry: readonly ProfileDimension[] = [
  {
    key: 'identity.current-role',
    family: 'identity',
    description: '当前身份与角色',
  },
  {
    key: 'communication.language',
    family: 'communication',
    description: '跨任务回复语言偏好',
  },
  {
    key: 'communication.conclusion-first',
    family: 'communication',
    description: '结论先行的表达偏好',
  },
  {
    key: 'communication.detail-level',
    family: 'communication',
    description: '详略与表格化表达偏好',
  },
  {
    key: 'communication.status-summary',
    family: 'communication',
    description: '结果汇报的详略与句式偏好',
  },
  {
    key: 'engineering.library-preference',
    family: 'engineering',
    description: '跨项目成熟库选择偏好（如 HTTP 用 got）',
  },
  {
    key: 'engineering.review-standard',
    family: 'engineering',
    description: '跨项目评审标准',
  },
  {
    key: 'engineering.testing-habit',
    family: 'engineering',
    description: '跨项目测试习惯',
  },
  {
    key: 'engineering.module-boundary',
    family: 'engineering',
    description: '模块解耦与文件拆分偏好',
  },
  {
    key: 'interests.current-research',
    family: 'interests',
    description: '持续研究方向',
  },
  {
    key: 'personal.current-constraint',
    family: 'personal',
    description: '长期工作方式与约束（不推断敏感属性）',
  },
  {
    key: 'personal.work-style',
    family: 'personal',
    description: '长期工作节奏与协作方式',
  },
];

const registryByKey = new Map(
  profileDimensionRegistry.map((dimension) => [dimension.key, dimension]),
);

export function isRegisteredDimension(key: string): boolean {
  return registryByKey.has(key);
}

export function registeredDimension(key: string): ProfileDimension {
  const dimension = registryByKey.get(key);
  if (!dimension) {
    throw new Error(`Profile key is not a registered stable dimension: ${key}`);
  }
  return dimension;
}
