// Only rules whose conditions depend on the states of the transition can be
// evaluated here. Azure still evaluates item- and user-dependent rules on save.
function conditionMatches(condition, from, to) {
  const { field, value, conditionType } = condition;
  if (field && field !== 'System.State') return false;
  const kind = typeof conditionType === 'string' ? conditionType.replace(/^\$/, '').toLowerCase() : conditionType;
  switch (kind) {
    case 1: case 'when': return field === 'System.State' && value === to;
    case 2: case 'whennot': return field === 'System.State' && value !== to;
    case 3: case 'whenchanged': return field === 'System.State' && from !== to;
    case 5: case 'whenwas': return field === 'System.State' && value === from;
    case 6: case 'whenstatechangedto': return value === to;
    default: return false;
  }
}

export function workflowTransitions(states, transitions, rules = []) {
  const available = new Set(states.map(({ name }) => name).filter(Boolean));
  const defined = new Map(Object.entries(transitions ?? {}).filter(([from]) => from));
  const restrictions = rules.filter(rule => !rule.isDisabled).flatMap(rule =>
    (rule.actions ?? []).filter(({ actionType, targetField }) =>
      [15, 'disallowValue', '$disallowValue'].includes(actionType) && targetField === 'System.State')
      .map(({ value }) => ({ to: value, conditions: rule.conditions ?? [] })));
  const disallowed = (from, to) => restrictions.some(rule =>
    rule.to === to && rule.conditions.every(condition => conditionMatches(condition, from, to)));
  return Object.fromEntries([...new Set([...available, ...defined.keys()])].map(from => {
    const destinations = defined.size ? (defined.get(from) ?? []).map(({ to }) => to) : [...available];
    return [from, destinations.filter(to => to !== from && available.has(to) && !disallowed(from, to))];
  }));
}

export function completionSteps(from, target, transitions, states) {
  if (from === target) return [];
  if (!transitions) return [target];
  const eligible = new Set(states.filter(state => !['removed', 'completed'].includes(state.category)).map(state => state.name));
  eligible.add(target);
  const queue = [[from, []]], seen = new Set([from]);
  for (const [state, path] of queue) {
    const nextStates = Object.hasOwn(transitions, state) ? transitions[state] : [];
    for (const next of nextStates) {
      if (seen.has(next) || !eligible.has(next)) continue;
      const steps = [...path, next];
      if (next === target) return steps;
      seen.add(next);
      queue.push([next, steps]);
    }
  }
  throw new Error(`El flujo de Azure no ofrece una ruta de «${from}» a «${target}». Revisa el estado de la tarea en su editor.`);
}
