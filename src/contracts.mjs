export const resultSchema = {
  type: 'object',
  properties: {
    status: { type: 'string', enum: ['completed', 'needs_changes', 'blocked'] },
    summary: { type: 'string' },
    artifacts: { type: 'array', items: { type: 'string' } },
    checks: { type: 'array', items: { type: 'string' } },
    issues: { type: 'array', items: { type: 'string' } },
    decision: { type: 'string', enum: ['ready', 'clarify', 'complete', 'revise', 'consult', 'none'] },
    specification: { type: 'string' }
  },
  required: ['status', 'summary', 'artifacts', 'checks', 'issues', 'decision', 'specification'],
  additionalProperties: false
};

export function validateResult(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid result object');
  for (const [key, schema] of Object.entries(resultSchema.properties)) {
    const field = value[key];
    if (schema.type === 'array') {
      if (!Array.isArray(field) || field.some(item => typeof item !== 'string')) throw new Error(`Invalid ${key}`);
    } else if (typeof field !== 'string' || (schema.enum && !schema.enum.includes(field))) {
      throw new Error(`Invalid ${key}`);
    }
  }
  if (Object.keys(value).some(key => !resultSchema.required.includes(key))) throw new Error('Unexpected result field');
  return value;
}
