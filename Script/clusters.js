/**
 * Clusters (groups of districts) for the mission viewer.
 * The same file is used by the NCMC, CMM, NMM and WMC viewers.
 *
 * 1. loadClusterTotals(sb, missionId, year)
 *    Real tithe/offering totals per cluster for one year (used by the home page pie).
 * 2. Churches page: groups the district tables by cluster, with a subtotal row per
 *    cluster and a cluster filter. It hooks into the page's own renderTables(), so the
 *    page keeps computing its own totals and footer.
 */
(function () {
  const PAGE = 1000; // Supabase returns at most 1000 rows per request

  async function fetchAll(build) {
    const out = [];
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await build().range(from, from + PAGE - 1);
      if (error) throw error;
      out.push(...(data || []));
      if (!data || data.length < PAGE) return out;
    }
  }

  function chunks(arr, size) {
    const res = [];
    for (let i = 0; i < arr.length; i += size) res.push(arr.slice(i, i + size));
    return res;
  }

  /** districtId -> { id, name } of its cluster (null when not assigned yet) */
  async function loadDistrictClusters(sb, missionId) {
    const rows = await fetchAll(() => sb.from('districts')
      .select('id, cluster_id, clusters(id, name)').eq('mission_id', missionId).order('id'));
    const map = new Map();
    rows.forEach(d => map.set(d.id, d.clusters ? { id: d.clusters.id, name: d.clusters.name } : null));
    return map;
  }

  const UNASSIGNED = 'Not yet in a cluster';

  window.loadClusterTotals = async function (sb, missionId, year) {
    const districtCluster = await loadDistrictClusters(sb, missionId);
    const districtIds = [...districtCluster.keys()];
    if (!districtIds.length) return [];

    const churches = [];
    for (const part of chunks(districtIds, 200)) {
      churches.push(...await fetchAll(() => sb.from('churches').select('id, district_id').in('district_id', part).order('id')));
    }
    const churchDistrict = new Map(churches.map(c => [c.id, c.district_id]));
    const churchIds = [...churchDistrict.keys()];

    const totals = new Map(); // cluster name -> { name, tithes, offerings }
    const bucket = churchId => {
      const cl = districtCluster.get(churchDistrict.get(churchId));
      const name = cl ? cl.name : UNASSIGNED;
      if (!totals.has(name)) totals.set(name, { name, tithes: 0, offerings: 0, unassigned: !cl });
      return totals.get(name);
    };

    for (const part of chunks(churchIds, 200)) {
      const [t, o] = await Promise.all([
        fetchAll(() => sb.from('tithes').select('id, church_id, amount').in('church_id', part).eq('year', year).order('id')),
        fetchAll(() => sb.from('offerings').select('id, church_id, amount').in('church_id', part).eq('year', year).order('id'))
      ]);
      t.forEach(r => { bucket(r.church_id).tithes += parseFloat(r.amount || 0); });
      o.forEach(r => { bucket(r.church_id).offerings += parseFloat(r.amount || 0); });
    }

    return [...totals.values()].sort((a, b) =>
      (a.unassigned ? 1 : 0) - (b.unassigned ? 1 : 0) || a.name.localeCompare(b.name));
  };

  /** Colours for any number of pie slices. */
  window.CLUSTER_COLORS = ['#4f7cff', '#f59e0b', '#22c55e', '#e879f9', '#facc15', '#38bdf8', '#f97316', '#a78bfa', '#14b8a6', '#fb7185'];
  window.clusterColor = i => window.CLUSTER_COLORS[i % window.CLUSTER_COLORS.length];
  window.clusterGlow = i => window.clusterColor(i) + '99';

  // ── Churches page: group district tables by cluster ─────────────────────────
  if (typeof window.renderTables !== 'function' || !document.getElementById('tithesTableBody')) return;

  const fmt = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let districtCluster = null;
  let loading = null;
  let filter = '';

  function cells(row, withChurches) {
    const v = row.y2026 - row.y2025;
    const p = row.y2025 > 0 ? Number(((v / row.y2025) * 100).toFixed(0)) : 0;
    return `<td>${fmt.format(row.y2026)}</td>
      <td>${fmt.format(row.y2025)}</td>
      <td class="${v >= 0 ? 'pos' : 'neg'}">${v >= 0 ? '' : '('}${fmt.format(Math.abs(v))}${v >= 0 ? '' : ')'}</td>
      <td class="${p >= 0 ? 'pos' : 'neg'}">${p >= 0 ? '' : '('}${Math.abs(p)}%${p >= 0 ? '' : ')'}</td>` +
      (withChurches === undefined ? '' : `<td>${withChurches}</td>`);
  }

  function sumYears(data, churchIds) {
    const res = { y2025: 0, y2026: 0 };
    data.forEach(r => {
      if (!churchIds.has(r.church_id)) return;
      if (r.year === 2025) res.y2025 += parseFloat(r.amount || 0);
      else if (r.year === 2026) res.y2026 += parseFloat(r.amount || 0);
    });
    return res;
  }

  function ensureFilter(groups) {
    let sel = document.getElementById('clusterFilter');
    if (!sel) {
      const tabs = document.querySelector('.table-tabs');
      if (!tabs) return;
      sel = document.createElement('select');
      sel.id = 'clusterFilter';
      sel.className = 'cluster-filter';
      sel.addEventListener('change', () => { filter = sel.value; regroup(); });
      tabs.appendChild(sel);
    }
    sel.innerHTML = '<option value="">All clusters</option>' +
      groups.map(g => `<option value="${esc(g.key)}">${esc(g.name)}</option>`).join('');
    sel.value = groups.some(g => g.key === filter) ? filter : '';
    filter = sel.value;
  }

  function regroup() {
    if (!districtCluster || !DISTRICTS_DATA.length) return;
    // Only group once at least one district has a cluster.
    if (![...districtCluster.values()].some(Boolean)) return;

    const groupsByKey = new Map();
    DISTRICTS_DATA.forEach(d => {
      const cl = districtCluster.get(d.id);
      const key = cl ? 'c' + cl.id : 'none';
      if (!groupsByKey.has(key)) groupsByKey.set(key, { key, name: cl ? cl.name : UNASSIGNED, unassigned: !cl, districts: [] });
      const churchIds = new Set(CHURCHES_DATA.filter(c => c.district_id === d.id).map(c => c.id));
      groupsByKey.get(key).districts.push({
        name: d.name,
        churches: churchIds.size,
        tithes: sumYears(TITHES_DATA, churchIds),
        offerings: sumYears(OFFERINGS_DATA, churchIds)
      });
    });
    const groups = [...groupsByKey.values()].sort((a, b) =>
      (a.unassigned ? 1 : 0) - (b.unassigned ? 1 : 0) || a.name.localeCompare(b.name));
    ensureFilter(groups);

    const shown = filter ? groups.filter(g => g.key === filter) : groups;
    let n = 0, m = 0;
    const tithesRows = [], offerRows = [];
    shown.forEach(g => {
      const t = g.districts.reduce((s, d) => ({ y2025: s.y2025 + d.tithes.y2025, y2026: s.y2026 + d.tithes.y2026 }), { y2025: 0, y2026: 0 });
      const o = g.districts.reduce((s, d) => ({ y2025: s.y2025 + d.offerings.y2025, y2026: s.y2026 + d.offerings.y2026 }), { y2025: 0, y2026: 0 });
      const churchCount = g.districts.reduce((s, d) => s + d.churches, 0);
      const label = `${esc(g.name)} <span class="cluster-count">${g.districts.length} district${g.districts.length === 1 ? '' : 's'}</span>`;
      tithesRows.push(`<tr class="cluster-row${g.unassigned ? ' unassigned' : ''}"><td colspan="2">${label}</td>${cells(t, churchCount)}</tr>`);
      offerRows.push(`<tr class="cluster-row${g.unassigned ? ' unassigned' : ''}"><td colspan="2">${label}</td>${cells(o)}</tr>`);
      g.districts.forEach(d => {
        const jsName = String(d.name).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/"/g, '&quot;');
        tithesRows.push(`<tr><td>${++n}</td><td class="district">${esc(d.name)}</td>${cells(d.tithes,
          `<button class="church-count-btn" onclick="openChurchModal('${jsName}')">${d.churches}</button>`)}</tr>`);
        offerRows.push(`<tr><td>${++m}</td><td class="district">${esc(d.name)}</td>${cells(d.offerings)}</tr>`);
      });
    });
    document.getElementById('tithesTableBody').innerHTML = tithesRows.join('');
    document.getElementById('offeringsTableBody').innerHTML = offerRows.join('');
  }

  // Inject the small amount of styling this needs (keeps each page's CSS untouched).
  const style = document.createElement('style');
  style.textContent = `
    tr.cluster-row td { background: rgba(245,166,35,0.16); color: #f5a623; font-weight: 800; letter-spacing: 0.03em; text-transform: uppercase; }
    tr.cluster-row.unassigned td { background: rgba(148,163,184,0.16); color: #94a3b8; }
    tr.cluster-row .cluster-count { font-weight: 600; font-size: 0.75em; opacity: 0.8; text-transform: none; margin-left: 0.4em; }
    .cluster-filter { margin-left: auto; padding: 6px 10px; border-radius: 8px; border: 1px solid rgba(255,255,255,0.35);
      background: rgba(10,30,110,0.6); color: #fff; font-weight: 700; font-size: 0.8rem; cursor: pointer; }
    .cluster-filter option { color: #0a1e6e; background: #fff; }
  `;
  document.head.appendChild(style);

  const pageRenderTables = window.renderTables;
  window.renderTables = function () {
    pageRenderTables.apply(this, arguments);
    if (districtCluster) { regroup(); return; }
    if (!loading && typeof sb !== 'undefined' && DISTRICTS_DATA.length) {
      // All districts on this page belong to one mission; look up their clusters.
      loading = fetchAll(() => sb.from('districts').select('id, clusters(id, name)')
        .in('id', DISTRICTS_DATA.map(d => d.id)).order('id'))
        .then(rows => {
          districtCluster = new Map(rows.map(d => [d.id, d.clusters ? { id: d.clusters.id, name: d.clusters.name } : null]));
          regroup();
        })
        .catch(err => console.error('Could not load clusters:', err.message || err));
    }
  };
})();
