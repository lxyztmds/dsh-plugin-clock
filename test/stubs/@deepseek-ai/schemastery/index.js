// 仅用于离线单测的桩：真实 schemastery 由 DSH 宿主提供。
class Node {
  constructor(type) {
    this.type = type
    this.meta = {}
  }
  default(value) { this.meta.default = value; return this }
  description(value) { this.meta.description = value; return this }
  role(value) { this.meta.role = value; return this }
  step(value) { this.meta.step = value; return this }
  min(value) { this.meta.min = value; return this }
  max(value) { this.meta.max = value; return this }
}

const z = {
  string: () => new Node('string'),
  number: () => new Node('number'),
  boolean: () => new Node('boolean'),
  object: (shape) => ({ type: 'object', shape, meta: {} }),
}

export default z
