/**
 * 拓扑排序引擎 — 纯代码计算，零LLM推理
 *
 * 输入：工序节点列表 [{process_id, pre_process, next_process}]
 * 输出：合法 DAG 执行序列
 *   - 有依赖 → 串行强制顺序
 *   - 无依赖 → 自动并行分组
 *   - 循环依赖 → 阻断报错
 */

/**
 * Kahn 算法拓扑排序
 * @param {Array} nodes - [{id, deps:[前置id]}]
 * @returns {{ ok, sequence (分层), cycles (如果有) }}
 */
export function kahnSort(nodes) {
  const inDegree = {};
  const graph = {};
  const idSet = new Set(nodes.map(n => n.id));

  // 初始化所有节点
  for (const n of nodes) {
    inDegree[n.id] = 0;
    graph[n.id] = [];
  }

  // 建图：检查依赖是否存在
  for (const n of nodes) {
    const deps = n.deps || [];
    for (const dep of deps) {
      if (!idSet.has(dep)) {
        return { ok: false, error: `依赖节点不存在: ${dep}`, sequence: [], cycles: [dep] };
      }
      graph[dep].push(n.id);
      inDegree[n.id]++;
    }
  }

  // 检查自循环
  for (const n of nodes) {
    if ((n.deps || []).includes(n.id)) {
      return { ok: false, error: `自循环依赖: ${n.id}`, sequence: [], cycles: [n.id] };
    }
  }

  // Kahn 排序
  const queue = [];
  for (const n of nodes) {
    if (inDegree[n.id] === 0) queue.push(n.id);
  }

  const sorted = [];
  const visited = new Set();

  while (queue.length > 0) {
    // 同一批次无依赖 → 可并行
    const batch = [...queue];
    queue.length = 0;

    const batchResult = [];
    for (const id of batch) {
      if (visited.has(id)) continue;
      visited.add(id);
      batchResult.push(id);
      sorted.push(id);

      for (const neighbor of graph[id]) {
        inDegree[neighbor]--;
        if (inDegree[neighbor] === 0) {
          queue.push(neighbor);
        }
      }
    }
  }

  // 检查循环依赖
  if (visited.size !== nodes.length) {
    const unvisited = nodes.filter(n => !visited.has(n.id)).map(n => n.id);
    return { ok: false, error: `检测到循环依赖: ${unvisited.join(', ')}`, sequence: sorted, cycles: unvisited };
  }

  // 按拓扑序分层输出（每层可并行执行）
  return { ok: true, sequence: sorted, error: null, cycles: [] };
}

/**
 * 从 pre_process/next_process 提取依赖
 */
export function buildDependencyList(processes) {
  const nodeMap = {};
  for (const p of processes) {
    nodeMap[p.process_id] = p;
  }

  return processes.map(p => {
    const deps = [];
    // 前置工序：当前节点依赖前置完成
    if (p.pre_process && Array.isArray(p.pre_process)) {
      for (const preId of p.pre_process) {
        if (nodeMap[preId]) deps.push(preId);
      }
    }
    // 后置工序不产生依赖（后置工序依赖当前节点）
    return { id: p.process_id, deps };
  });
}

/**
 * 从命中节点自动补齐完整链路
 */
export function expandChain(processes, hitId) {
  const nodeMap = {};
  for (const p of processes) {
    nodeMap[p.process_id] = p;
  }

  const expanded = new Set();
  const queue = [hitId];

  // 向前补齐 pre_process
  while (queue.length > 0) {
    const current = queue.shift();
    if (expanded.has(current)) continue;
    expanded.add(current);

    const node = nodeMap[current];
    if (!node) continue;

    if (Array.isArray(node.pre_process)) {
      for (const preId of node.pre_process) {
        if (!expanded.has(preId)) queue.push(preId);
      }
    }
  }

  // 从所有已收集节点向后延伸 next_process
  const moreQueue = [...expanded];
  while (moreQueue.length > 0) {
    const current = moreQueue.shift();
    const node = nodeMap[current];
    if (!node) continue;

    if (Array.isArray(node.next_process)) {
      for (const nextId of node.next_process) {
        if (!expanded.has(nextId)) {
          expanded.add(nextId);
          moreQueue.push(nextId);
        }
      }
    }
  }

  return [...expanded].map(id => nodeMap[id]).filter(Boolean);
}

/**
 * 检查完整 DAG 合法性
 */
export function validateDAG(processes, edges) {
  // edges: [{from, to}]
  const nodes = {};
  for (const p of processes) {
    nodes[p.process_id] = p;
  }

  const errors = [];
  for (const edge of edges) {
    if (!nodes[edge.from]) errors.push(`源节点不存在: ${edge.from}`);
    if (!nodes[edge.to]) errors.push(`目标节点不存在: ${edge.to}`);
  }

  // 执行拓扑排序验证
  const nodeList = Object.values(nodes).map(n => ({
    id: n.process_id,
    deps: edges.filter(e => e.to === n.process_id).map(e => e.from),
  }));
  const sortResult = kahnSort(nodeList);

  return {
    valid: sortResult.ok && errors.length === 0,
    errors: [...errors, ...(sortResult.error ? [sortResult.error] : [])],
    sequence: sortResult.sequence,
    cycles: sortResult.cycles,
  };
}
