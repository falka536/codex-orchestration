export const resultSchema = {
  type: 'object',
  properties: {
    status: { type: 'string', enum: ['completed', 'needs_changes', 'blocked'] },
    summary: { type: 'string' },
    artifacts: { type: 'array', items: { type: 'string' } },
    checks: { type: 'array', items: { type: 'string' } },
    issues: { type: 'array', items: { type: 'string' } },
    decision: { type: 'string', enum: ['ready', 'clarify', 'complete', 'revise', 'consult', 'none'] },
    specification: { type: 'string' },
    specificationEdits: { type: 'array', items: {
      type: 'object', properties: { before: { type: 'string', minLength: 1 }, after: { type: 'string' } },
      required: ['before', 'after'], additionalProperties: false
    } },
    manualChecks: { type: 'array', items: { type: 'string', minLength: 1 } }
  },
  required: ['status', 'summary', 'artifacts', 'checks', 'issues', 'decision', 'specification', 'specificationEdits', 'manualChecks'],
  additionalProperties: false
};

export function validateResult(value, { allowLegacy = true } = {}) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid result object');
  for (const [key, schema] of Object.entries(resultSchema.properties)) {
    const field = value[key];
    // Older saved reports and programmatic runners omit the new, empty fields.
    if (allowLegacy && field === undefined && ['specificationEdits', 'manualChecks'].includes(key)) continue;
    if (schema.type === 'array') {
      if (!Array.isArray(field)) throw new Error(`Invalid ${key}`);
      if (key === 'specificationEdits') {
        if (field.some(edit => !edit || typeof edit !== 'object' || Array.isArray(edit)
          || typeof edit.before !== 'string' || !edit.before.trim() || typeof edit.after !== 'string'
          || Object.keys(edit).some(name => !['before', 'after'].includes(name)))) throw new Error(`Invalid ${key}`);
      } else if (field.some(item => typeof item !== 'string' || (key === 'manualChecks' && !item.trim()))) throw new Error(`Invalid ${key}`);
    } else if (typeof field !== 'string' || (schema.enum && !schema.enum.includes(field))) {
      throw new Error(`Invalid ${key}`);
    }
  }
  if (Object.keys(value).some(key => !resultSchema.required.includes(key))) throw new Error('Unexpected result field');
  return value;
}
