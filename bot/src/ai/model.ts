/**
 * Plain-JSON scorer models. Schema v1 is logistic regression; schema v2 is a
 * gradient-boosted tree ensemble. The Python trainer exports these exact
 * shapes, and the bot evaluates them with pure TypeScript so there is no Python
 * process, native dependency, or network call in the scan loop.
 */
export type AiModelTarget = 'persisted' | 'simulated' | 'landed';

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

export interface AiLinearModel {
  schemaVersion: 1;
  kind?: 'logistic';
  version: string;
  target: AiModelTarget;
  intercept: number;
  numeric: AiNumericTerm[];
  categorical: AiCategoricalTerm[];
  /** Threshold chosen by the trainer. The operator can override it in config. */
  threshold?: number;
  training?: Record<string, unknown>;
}

export interface AiNumericFeature {
  name: string;
  mean: number;
  scale: number;
  /** Value used when the feature is null or non-finite. */
  fill: number;
}

export interface AiCategoricalFeature {
  name: string;
  /** One-hot column order. Always includes "__other__". */
  values: string[];
}

export interface AiTreeLeaf {
  value: number;
}

export interface AiTreeSplit {
  feature: number;
  threshold: number;
  left: number;
  right: number;
}

export type AiTreeNode = AiTreeLeaf | AiTreeSplit;

export interface AiTree {
  nodes: AiTreeNode[];
}

export interface AiGbdtModel {
  schemaVersion: 2;
  kind: 'gbdt';
  version: string;
  target: AiModelTarget;
  features: {
    numeric: AiNumericFeature[];
    categorical: AiCategoricalFeature[];
  };
  trees: AiTree[];
  baseScore: number;
  learningRate: number;
  /** Platt calibration applied to the raw ensemble score. */
  calibration?: { slope: number; offset: number };
  threshold?: number;
  training?: Record<string, unknown>;
}

export type AiModel = AiLinearModel | AiGbdtModel;

const OTHER_CATEGORY = '__other__';
const MAX_TREES = 10_000;
const MAX_NODES_PER_TREE = 100_000;
const MAX_TOTAL_NODES = 1_000_000;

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

function integer(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new Error(`AI model field "${field}" must be an integer`);
  }
  return value;
}

function string(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`AI model field "${field}" must be a non-empty string`);
  }
  return value;
}

function stringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error(`AI model field "${field}" must be a non-empty array`);
  }
  const values = value.map((entry, index) => string(entry, `${field}[${index}]`));
  if (new Set(values).size !== values.length) {
    throw new Error(`AI model field "${field}" must not contain duplicates`);
  }
  return values;
}

function parseTarget(value: unknown): AiModelTarget {
  if (value !== 'persisted' && value !== 'simulated' && value !== 'landed') {
    throw new Error('AI model target must be "persisted", "simulated", or "landed"');
  }
  return value;
}

function parseThreshold(root: Record<string, unknown>): number | undefined {
  if (root.threshold === undefined) return undefined;
  const threshold = finite(root.threshold, 'threshold');
  if (threshold < 0 || threshold > 1) {
    throw new Error('AI model threshold must be between 0 and 1');
  }
  return threshold;
}

function parseTraining(root: Record<string, unknown>): Record<string, unknown> | undefined {
  if (root.training === undefined) return undefined;
  return record(root.training, 'training');
}

function parseLinear(root: Record<string, unknown>): AiLinearModel {
  const version = string(root.version, 'version');
  const target = parseTarget(root.target);
  const intercept = finite(root.intercept, 'intercept');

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

  const threshold = parseThreshold(root);
  const training = parseTraining(root);

  return {
    schemaVersion: 1,
    version,
    target,
    intercept,
    numeric,
    categorical,
    ...(threshold !== undefined ? { threshold } : {}),
    ...(training !== undefined ? { training } : {}),
  };
}

/**
 * Reject cycles and dangling children before a model can run in the scan loop.
 * Shared subtrees (a DAG) are allowed; sklearn exports proper trees.
 */
function assertAcyclic(nodes: AiTreeNode[], treeIndex: number): void {
  const state = new Uint8Array(nodes.length);
  const stack: Array<{ index: number; exit: boolean }> = [{ index: 0, exit: false }];

  while (stack.length > 0) {
    const frame = stack.pop()!;
    const node = nodes[frame.index];
    if (node === undefined) {
      throw new Error(`AI model trees[${treeIndex}] references a missing node`);
    }
    if (frame.exit) {
      state[frame.index] = 2;
      continue;
    }
    if (state[frame.index] === 1) {
      throw new Error(`AI model trees[${treeIndex}] contains a cycle`);
    }
    if (state[frame.index] === 2) continue;

    state[frame.index] = 1;
    stack.push({ index: frame.index, exit: true });
    if ('feature' in node) {
      stack.push({ index: node.left, exit: false });
      stack.push({ index: node.right, exit: false });
    }
  }
}

function parseGbdt(root: Record<string, unknown>): AiGbdtModel {
  if (root.kind !== 'gbdt') {
    throw new Error('AI model schemaVersion 2 requires kind "gbdt"');
  }

  const version = string(root.version, 'version');
  const target = parseTarget(root.target);

  const features = record(root.features, 'features');
  if (!Array.isArray(features.numeric)) {
    throw new Error('AI model features.numeric must be an array');
  }
  const numeric = features.numeric.map((entry, index) => {
    const term = record(entry, `features.numeric[${index}]`);
    const scale = finite(term.scale, `features.numeric[${index}].scale`);
    if (scale <= 0) {
      throw new Error(`AI model features.numeric[${index}].scale must be > 0`);
    }
    return {
      name: string(term.name, `features.numeric[${index}].name`),
      mean: finite(term.mean, `features.numeric[${index}].mean`),
      scale,
      fill: finite(term.fill, `features.numeric[${index}].fill`),
    } satisfies AiNumericFeature;
  });

  if (!Array.isArray(features.categorical)) {
    throw new Error('AI model features.categorical must be an array');
  }
  const categorical = features.categorical.map((entry, index) => {
    const term = record(entry, `features.categorical[${index}]`);
    const values = stringArray(term.values, `features.categorical[${index}].values`);
    if (!values.includes(OTHER_CATEGORY)) {
      throw new Error(
        `AI model features.categorical[${index}].values must include "${OTHER_CATEGORY}"`,
      );
    }
    return {
      name: string(term.name, `features.categorical[${index}].name`),
      values,
    } satisfies AiCategoricalFeature;
  });

  const featureCount =
    numeric.length + categorical.reduce((count, term) => count + term.values.length, 0);
  if (featureCount === 0) {
    throw new Error('AI model must define at least one feature');
  }

  if (!Array.isArray(root.trees) || root.trees.length === 0) {
    throw new Error('AI model trees must be a non-empty array');
  }
  if (root.trees.length > MAX_TREES) {
    throw new Error(`AI model trees must contain at most ${MAX_TREES} entries`);
  }

  let totalNodes = 0;
  const trees = root.trees.map((entry, treeIndex) => {
    const tree = record(entry, `trees[${treeIndex}]`);
    if (!Array.isArray(tree.nodes) || tree.nodes.length === 0) {
      throw new Error(`AI model trees[${treeIndex}].nodes must be a non-empty array`);
    }
    if (tree.nodes.length > MAX_NODES_PER_TREE) {
      throw new Error(
        `AI model trees[${treeIndex}].nodes must contain at most ${MAX_NODES_PER_TREE} entries`,
      );
    }
    const nodeCount = tree.nodes.length;
    totalNodes += nodeCount;
    if (totalNodes > MAX_TOTAL_NODES) {
      throw new Error(`AI model must contain at most ${MAX_TOTAL_NODES} nodes`);
    }

    const nodes = tree.nodes.map((nodeEntry, nodeIndex) => {
      const node = record(nodeEntry, `trees[${treeIndex}].nodes[${nodeIndex}]`);
      const hasValue = node.value !== undefined;
      const hasFeature = node.feature !== undefined;
      if (hasValue && hasFeature) {
        throw new Error(
          `AI model trees[${treeIndex}].nodes[${nodeIndex}] cannot be both a leaf and a split`,
        );
      }
      if (hasValue) {
        return { value: finite(node.value, `trees[${treeIndex}].nodes[${nodeIndex}].value`) };
      }
      if (!hasFeature) {
        throw new Error(
          `AI model trees[${treeIndex}].nodes[${nodeIndex}] must have a value or a feature`,
        );
      }

      const feature = integer(node.feature, `trees[${treeIndex}].nodes[${nodeIndex}].feature`);
      if (feature < 0 || feature >= featureCount) {
        throw new Error(
          `AI model trees[${treeIndex}].nodes[${nodeIndex}].feature is out of range`,
        );
      }
      const left = integer(node.left, `trees[${treeIndex}].nodes[${nodeIndex}].left`);
      const right = integer(node.right, `trees[${treeIndex}].nodes[${nodeIndex}].right`);
      if (
        left < 0 ||
        left >= nodeCount ||
        right < 0 ||
        right >= nodeCount ||
        left === right
      ) {
        throw new Error(
          `AI model trees[${treeIndex}].nodes[${nodeIndex}] has invalid children`,
        );
      }
      return {
        feature,
        threshold: finite(node.threshold, `trees[${treeIndex}].nodes[${nodeIndex}].threshold`),
        left,
        right,
      } satisfies AiTreeSplit;
    });

    assertAcyclic(nodes, treeIndex);
    return { nodes } satisfies AiTree;
  });

  const baseScore = finite(root.baseScore, 'baseScore');
  const learningRate = finite(root.learningRate, 'learningRate');
  if (learningRate <= 0) {
    throw new Error('AI model learningRate must be > 0');
  }

  let calibration: { slope: number; offset: number } | undefined;
  if (root.calibration !== undefined) {
    const entry = record(root.calibration, 'calibration');
    calibration = {
      slope: finite(entry.slope, 'calibration.slope'),
      offset: finite(entry.offset, 'calibration.offset'),
    };
  }

  const threshold = parseThreshold(root);
  const training = parseTraining(root);

  return {
    schemaVersion: 2,
    kind: 'gbdt',
    version,
    target,
    features: { numeric, categorical },
    trees,
    baseScore,
    learningRate,
    ...(calibration !== undefined ? { calibration } : {}),
    ...(threshold !== undefined ? { threshold } : {}),
    ...(training !== undefined ? { training } : {}),
  };
}

export function parseAiModel(raw: unknown): AiModel {
  const root = record(raw, 'root');
  if (root.schemaVersion === 1) return parseLinear(root);
  if (root.schemaVersion === 2) return parseGbdt(root);
  throw new Error(
    'AI model schemaVersion must be 1 (logistic regression) or 2 (gradient-boosted trees)',
  );
}

function sigmoid(value: number): number {
  if (value >= 0) return 1 / (1 + Math.exp(-value));
  const exp = Math.exp(value);
  return exp / (1 + exp);
}

function probability(z: number): number {
  const value = sigmoid(z);
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0.5;
}

function linearRaw(
  model: AiLinearModel,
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

  return z;
}

function gbdtFeatureVector(
  model: AiGbdtModel,
  numeric: Record<string, number | null | undefined>,
  categorical: Record<string, string | undefined>,
): number[] {
  const values: number[] = [];

  for (const term of model.features.numeric) {
    const raw = numeric[term.name];
    const value = typeof raw === 'number' && Number.isFinite(raw) ? raw : term.fill;
    values.push((value - term.mean) / term.scale);
  }

  for (const term of model.features.categorical) {
    const observed = categorical[term.name];
    let selected = observed === undefined ? -1 : term.values.indexOf(observed);
    if (selected === -1) selected = term.values.indexOf(OTHER_CATEGORY);
    for (let index = 0; index < term.values.length; index++) {
      values.push(index === selected ? 1 : 0);
    }
  }

  return values;
}

function gbdtRaw(
  model: AiGbdtModel,
  numeric: Record<string, number | null | undefined>,
  categorical: Record<string, string | undefined>,
): number {
  const values = gbdtFeatureVector(model, numeric, categorical);
  let score = model.baseScore;

  for (const tree of model.trees) {
    let index = 0;
    for (let step = 0; step <= tree.nodes.length; step++) {
      const node = tree.nodes[index];
      if (node === undefined) break;
      if (!('feature' in node)) {
        score += model.learningRate * node.value;
        break;
      }
      index = values[node.feature]! <= node.threshold ? node.left : node.right;
    }
  }

  const calibration = model.calibration;
  return calibration !== undefined
    ? calibration.slope * score + calibration.offset
    : score;
}

/**
 * Evaluate a model. Missing or non-finite numerics use their training fill
 * value; unseen categories use the "__other__" column. The result is always a
 * finite probability in [0, 1].
 */
export function predictProbability(
  model: AiModel,
  numeric: Record<string, number | null | undefined>,
  categorical: Record<string, string | undefined>,
): number {
  return model.schemaVersion === 1
    ? probability(linearRaw(model, numeric, categorical))
    : probability(gbdtRaw(model, numeric, categorical));
}

export function aiModelFeatureCount(model: AiModel): number {
  return model.schemaVersion === 1
    ? model.numeric.length + model.categorical.length
    : model.features.numeric.length +
        model.features.categorical.reduce((count, term) => count + term.values.length, 0);
}

export function aiModelKind(model: AiModel): 'logistic' | 'gbdt' {
  return model.schemaVersion === 1 ? 'logistic' : 'gbdt';
}
