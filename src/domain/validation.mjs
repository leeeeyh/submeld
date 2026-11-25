import { AppError } from './errors.mjs';
import { validatePipeline } from './processors.mjs';

export function requiredText(value, label, limit) {
  if (typeof value !== 'string' || !value.trim()) throw new AppError(`请填写${label}`);
  if (value.length > limit) throw new AppError(`${label}过长（上限 ${limit} 字符）`);
  return value.trim();
}

export function optionalText(value, label, limit) {
  return value == null || value === '' || (typeof value === 'string' && !value.trim())
    ? ''
    : requiredText(value, label, limit);
}

export function choice(value, values, label) {
  if (!values.includes(value)) throw new AppError(`请选择有效的${label}`);
  return value;
}

export function interval(value, fallback) {
  const minutes = value == null || value === '' ? fallback : Number(value);
  if (!Number.isInteger(minutes) || minutes < 0 || minutes > 10080 || (minutes && minutes < 5)) {
    throw new AppError('刷新间隔填写 0（关闭）或 5 至 10080 分钟');
  }
  return minutes;
}

export function validateLegacyPipeline(value) {
  if (value == null) return [];
  if (
    !Array.isArray(value) ||
    value.length > 30 ||
    value.some((step) => !step || typeof step !== 'object' || typeof step.type !== 'string')
  ) {
    throw new AppError('兼容操作需要填写 Sub-Store 处理步骤数组');
  }
  return value;
}

export function pipelineFields(body) {
  return {
    pipeline: validatePipeline(body.pipeline),
    legacyPipeline: validateLegacyPipeline(body.legacyPipeline),
  };
}
