// Read one level at a time: no fixed depth or result cap hides old iterations.
export async function readIterationTree(project, get) {
  const iterations = [];
  async function visit(segments, supplied) {
    const node = supplied ?? await get(segments);
    if (!node) throw new Error('No se pudo leer el árbol completo de iteraciones.');
    if (segments.length) iterations.push({ id: node.identifier, name: node.name,
      hasChildren: !!node.hasChildren || !!node.children?.length, path: [project, ...segments].join('\\'), attributes: node.attributes ?? {} });
    let children = node.children;
    if (node.hasChildren && !children?.length) {
      const expanded = await get(segments);
      children = expanded?.children;
      if (!children?.length) throw new Error('Azure no devolvió todas las iteraciones. Actualiza de nuevo.');
    }
    for (const child of children ?? []) await visit([...segments, child.name], child.hasChildren ? undefined : child);
  }
  await visit([]);
  return iterations;
}

export const iterationSegments = path => path.split(/[\\/]/).filter(Boolean);
const key = segments => segments.join('\\').toLowerCase();
const dateFields = ['startDate', 'finishDate'];
const sameDates = (node, dates) => dateFields.every(field => Date.parse(node.attributes?.[field]) === Date.parse(dates[field]));
const dateText = dates => `${dates.startDate.slice(0, 10)} — ${dates.finishDate.slice(0, 10)}`;

export async function renameDatedIteration(nodes, { id, path, parentPath, name, dates }) {
  const from = iterationSegments(path), parent = iterationSegments(parentPath), to = [...parent, name];
  const oldParent = from.slice(0, -1), oldName = from.at(-1), newFolder = key(oldParent) !== key(parent);
  const range = dateText(dates);
  const changedDates = () => new Error(`Las fechas de «${path}» ya no coinciden con el tramo revisado (${range}). Actualiza el histórico antes de renombrar.`);
  const verified = async (location, node = null) => {
    const label = location.join('\\');
    let updated = node ?? await nodes.get(location);
    if (updated?.identifier !== id || updated.name !== location.at(-1)) throw new Error(`Azure DevOps no confirmó «${label}». Tramo original: ${range}.`);
    if (sameDates(updated, dates)) return updated;
    try {
      await nodes.update(location, { attributes: dates });
      updated = await nodes.get(location);
      if (updated?.identifier === id && sameDates(updated, dates)) return updated;
    } catch (error) {
      throw new Error(`No se pudieron recuperar las fechas de «${label}» (${range}): ${error.message}`, { cause: error });
    }
    throw new Error(`Azure DevOps no confirmó las fechas de «${label}». Tramo original: ${range}.`);
  };
  const writeAndVerify = async (location, write) => {
    try { await write(); }
    catch (error) {
      const current = await nodes.get(location).catch(() => null);
      if (current?.identifier === id && current.name === location.at(-1)) return verified(location, current);
      throw new Error(`${error.message} Tramo original: ${range}.`, { cause: error });
    }
    return verified(location);
  };
  const target = await nodes.get(to);
  if (target?.identifier === id && target.name === name) {
    if (dateFields.some(field => target.attributes?.[field] && Date.parse(target.attributes[field]) !== Date.parse(dates[field]))) throw changedDates();
    return verified(to, target);
  }
  if (target && target.identifier !== id) throw new Error(`Ya existe «${to.join('\\')}». Elige otro nombre.`);
  const node = await nodes.get(from);
  if (node?.identifier !== id) throw new Error(`«${path}» ya no es la misma iteración. Actualiza el histórico.`);
  if (!sameDates(node, dates)) throw changedDates();

  if (!newFolder) {
    return writeAndVerify(to, () => nodes.update(from, { name, attributes: dates }));
  }
  await nodes.folders(parent);
  const moved = [...parent, oldName], renamed = [...oldParent, name];
  if (!await nodes.get(moved)) {
    const current = await writeAndVerify(moved, () => nodes.create(parent, { id: node.id }));
    return oldName === name ? current : writeAndVerify(to, () => nodes.update(moved, { name, attributes: dates }));
  }
  if (!await nodes.get(renamed)) {
    const current = await writeAndVerify(renamed, () => nodes.update(from, { name, attributes: dates }));
    return writeAndVerify(to, () => nodes.create(parent, { id: current.id }));
  }
  throw new Error(`No se puede mover «${path}» porque hay nombres repetidos en las dos carpetas.`);
}

export async function applyMissingIterationDates(nodes, { id, path, startDate, finishDate }) {
  const segments = iterationSegments(path), node = await nodes.get(segments);
  const expected = { startDate, finishDate };
  if (!segments.length || node?.identifier !== id || node.hasChildren || node.children?.length) throw new Error('La iteración ha cambiado. Actualiza el histórico.');
  if (dateFields.some(field => node.attributes?.[field] && String(node.attributes[field]).slice(0, 10) !== expected[field])) {
    throw new Error('Azure ya tiene fechas distintas a la propuesta. Actualiza el histórico antes de aplicar cambios.');
  }
  const dates = Object.fromEntries(dateFields.map(field => [field, node.attributes?.[field] || `${expected[field]}T00:00:00Z`]));
  if (!dateFields.every(field => node.attributes?.[field])) await nodes.update(segments, { attributes: dates });
  const updated = await nodes.get(segments);
  if (updated?.identifier !== id || !sameDates(updated, dates)) throw new Error('Azure DevOps no confirmó las fechas de la iteración.');
  return updated;
}
