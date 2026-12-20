// Flow fixture only: no AI invocation, source edits, or real test execution.
export function createDemoRunner() {
  return async (role, { round }) => ({
    status: round === 1 && role !== 'worker' ? 'needs_changes' : 'completed',
    summary: round === 1 ? 'DEMO: 境界条件の修正を依頼' : 'DEMO: 修正後の工程を確認',
    artifacts: [],
    checks: role === 'tester' ? ['DEMO fixture: real tests were not executed'] : [],
    issues: round === 1 && role !== 'worker' ? ['DEMO: 境界条件の指摘'] : [],
    decision: role === 'leader' ? (round === 1 ? 'revise' : 'complete') : 'none',
    specification: ''
  });
}
