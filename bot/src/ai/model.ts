/**
 * Plain-JSON logistic-regression model. The Python trainer exports this exact
 * shape, and the bot evaluates it with pure TypeScript so there is no Python
 * process, native dependency, or network call in the scan loop.
 */
export interface AiNumericTerm {
  name: string;
  mean: number;
  scale: number;
  weight: number;
  /** Value used when the feature is null or non-finite. */
  fill: number;
}

export interface AiCategoricalTerm {
  name: string;
  values: Record<string, number>;
  /** Coefficient for an unseen or low-frequency category. */
  other: number;
}

export interface AiModel {
  schemaVersion: 1;
  version: string;
  target: 'persisted' | 'simulated' | 'landed';
  intercept: number;
  numeric: AiNumericTerm[];
  categorical: AiCategoricalTerm[];
  /** Threshold chosen by the trainer. The operator can override it in config. */
  threshold?: number;
  training?: Record<string, unknown>;
}

function record(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`AI model field "${field}" must be an object`);
  }
  return value as Record<string, unknown>;
}

function finite(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`AI model field "${field}" must be a finite number`);
  }
  return value;
}

function string(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`AI model field "${field}" must be a non-empty string`);
  }
  return value;
}

export function parseAiModel(raw: unknown): AiModel {
  const root = record(raw, 'root');
  if (root.schemaVersion !== 1) {
    throw new Error('AI model schemaVersion must be 1');
  }

  const target = root.target;
  if (target !== 'persisted' && target !== 'simulated' && target !== 'landed') {
    throw new Error('AI model target must be "persisted", "simulated", or "landed"');
  }

  const intercept = finite(root.intercept, 'intercept');
  const version = string(root.version, 'version');

  if (!Array.isArray(root.numeric)) {
    throw new Error('AI model numeric must be an array');
  }
  const numeric = root.numeric.map((entry, index) => {
    const term = record(entry, `numeric[${index}]`);
    const scale = finite(term.scale, `numeric[${index}].scale`);
    if (scale <= 0) {
      throw new Error(`AI model numeric[${index}].scale must be > 0`);
    }
    return {
      name: string(term.name, `numeric[${index}].name`),
      mean: finite(term.mean, `numeric[${index}].mean`),
      scale,
      weight: finite(term.weight, `numeric[${index}].weight`),
      fill: finite(term.fill, `numeric[${index}].fill`),
    } satisfies AiNumericTerm;
  });

  if (!Array.isArray(root.categorical)) {
    throw new Error('AI model categorical must be an array');
  }
  const categorical = root.categorical.map((entry, index) => {
    const term = record(entry, `categorical[${index}]`);
    const values = record(term.values, `categorical[${index}].values`);
    const coefficients = Object.create(null) as Record<string, number>;
    for (const [key, value] of Object.entries(values)) {
      coefficients[key] = finite(value, `categorical[${index}].values.${key}`);
    }
    return {
      name: string(term.name, `categorical[${index}].name`),
      values: coefficients,
      other: finite(term.other, `categorical[${index}].other`),
    } satisfies AiCategoricalTerm;
  });

  let threshold: number | undefined;
  if (root.threshold !== undefined) {
    threshold = finite(root.threshold, 'threshold');
    if (threshold < 0 || threshold > 1) {
      throw new Error('AI model threshold must be between 0 and 1');
    }
  }

  return {
    schemaVersion: 1,
    version,
    target,
    intercept,
    numeric,
    categorical,
    ...(threshold !== undefined ? { threshold } : {}),
    ...(root.training !== undefined
      ? { training: record(root.training, 'training') }
      : {}),
  };
}

function sigmoid(value: number): number {
  if (value >= 0) return 1 / (1 + Math.exp(-value));
  const exp = Math.exp(value);
  return exp / (1 + exp);
}

/**
 * Evaluate the linear model. Missing or non-finite numerics use their training
 * fill value; unseen categories use the "other" coefficient. The result is
 * always a finite probability in [0, 1].
 */
export function predictProbability(
  model: AiModel,
  numeric: Record<string, number | null | undefined>,
  categorical: Record<string, string | undefined>,
): number {
  let z = model.intercept;

  for (const term of model.numeric) {
    const raw = numeric[term.name];
    const value = typeof raw === 'number' && Number.isFinite(raw) ? raw : term.fill;
    z += term.weight * ((value - term.mean) / term.scale);
  }

  for (const term of model.categorical) {
    const value = categorical[term.name];
    z +=
      value !== undefined && Object.hasOwn(term.values, value)
        ? term.values[value]!
        : term.other;
  }

  const probability = sigmoid(z);
  return Number.isFinite(probability) ? Math.min(1, Math.max(0, probability)) : 0.5;
}
