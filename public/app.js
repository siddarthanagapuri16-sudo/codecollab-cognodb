/**
 * CodeCollab frontend — deliberately framework-free.
 *
 * Structure:
 *   1. api()          - single fetch wrapper, all HTTP calls go through it
 *   2. helpers         - small DOM/formatting utilities
 *   3. views           - one render function per route, each returns/sets innerHTML
 *   4. router          - hash-based, maps "#/developers/:id" style routes to views
 *
 * There's no build step on purpose: this is meant to run by opening the page
 * (served by the Express backend as static files) with zero tooling.
 */

const content = document.getElementById('content');
const dbStatusEl = document.getElementById('db-status');

// ── 1. API client ──────────────────────────────────────────────────────

async function api(path) {
  const res = await fetch(`/api${path}`);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(body.message || `Request failed (${res.status})`);
    err.status = res.status;
    err.code = body.error;
    throw err;
  }
  return body;
}

async function checkDbHealth() {
  try {
    const health = await api('/health');
    dbStatusEl.textContent = health.database === 'connected' ? 'Database connected' : 'Database degraded';
    dbStatusEl.className = `db-status ${health.database === 'connected' ? 'db-status--ok' : 'db-status--down'}`;
  } catch (e) {
    dbStatusEl.textContent = 'Database unreachable';
    dbStatusEl.className = 'db-status db-status--down';
  }
}

// ── 2. Small helpers ───────────────────────────────────────────────────

function esc(str) {
  const div = document.createElement('div');
  div.textContent = str ?? '';
  return div.innerHTML;
}

function initials(name = '') {
  return name.split(' ').map((p) => p[0]).slice(0, 2).join('').toUpperCase();
}

function avatarHtml(name, color) {
  return `<div class="avatar" style="background:${color || '#6366f1'}">${esc(initials(name))}</div>`;
}

function skeletonGrid(n = 6) {
  return `<div class="grid">${Array.from({ length: n })
    .map(() => '<div class="card static" style="height:96px"><div class="skeleton" style="height:16px;width:60%;margin-bottom:10px"></div><div class="skeleton" style="height:12px;width:40%"></div></div>')
    .join('')}</div>`;
}

function errorBox(message) {
  return `<div class="state-box error">⚠ ${esc(message)}</div>`;
}

function emptyBox(message) {
  return `<div class="state-box">${esc(message)}</div>`;
}

function setContent(html) {
  content.innerHTML = html;
}

/** Wraps a view's data-fetching + rendering so loading/error states are handled once, everywhere. */
async function renderAsync({ loadingHtml, load, render }) {
  setContent(loadingHtml);
  try {
    const data = await load();
    setContent(render(data));
  } catch (err) {
    setContent(errorBox(err.message || 'Something went wrong.'));
  }
}

// ── 3. Views ───────────────────────────────────────────────────────────

async function viewDevelopers(params, query) {
  await renderAsync({
    loadingHtml: pageShell('Developers', 'Everyone in the network, and what they know.', skeletonGrid()),
    load: () => api(`/developers${query.skill ? `?skill=${encodeURIComponent(query.skill)}` : ''}`),
    render: (devs) => pageShell(
      'Developers',
      'Everyone in the network, and what they know.',
      `
      <div class="toolbar">
        <input type="text" id="dev-search" placeholder="Search by name…" value="${esc(query.search || '')}" />
      </div>
      ${devs.length === 0 ? emptyBox('No developers match that filter.') : `
      <div class="grid">
        ${devs.map((d) => `
          <a href="#/developers/${d.id}" class="card">
            <div class="card-title-row">
              ${avatarHtml(d.name, d.avatarColor)}
              <div>
                <h3>${esc(d.name)}</h3>
                <p class="card-sub">${d.yearsExperience} yrs experience</p>
              </div>
            </div>
            <div class="chip-row">
              ${d.skills.slice(0, 4).map((s) => `<span class="chip">${esc(s)}</span>`).join('')}
              ${d.skills.length > 4 ? `<span class="chip">+${d.skills.length - 4}</span>` : ''}
            </div>
          </a>
        `).join('')}
      </div>`}
      `
    ),
  });

  const searchInput = document.getElementById('dev-search');
  if (searchInput) {
    searchInput.addEventListener('input', debounce((e) => {
      window.location.hash = `#/developers${e.target.value ? `?search=${encodeURIComponent(e.target.value)}` : ''}`;
    }, 300));
  }

  // client-side search filter re-fetch (kept simple: full re-render via hash change above)
}

async function viewDeveloperDetail(params) {
  await renderAsync({
    loadingHtml: pageShell('Loading…', '', '<div class="skeleton" style="height:120px"></div>'),
    load: async () => {
      const [dev, recs] = await Promise.all([
        api(`/developers/${params.id}`),
        api(`/graph/recommend/${params.id}?hops=2&limit=6`),
      ]);
      return { dev, recs };
    },
    render: ({ dev, recs }) => `
      <a href="#/developers" class="back-link">← All developers</a>
      <div class="detail-header">
        ${avatarHtml(dev.name, dev.avatarColor)}
        <div>
          <h1>${esc(dev.name)}</h1>
          <p>${esc(dev.bio || '')} · ${dev.yearsExperience} yrs experience</p>
        </div>
      </div>

      <div class="two-col">
        <div>
          <div class="section">
            <h2>Skills</h2>
            ${dev.skills.length === 0 ? emptyBox('No skills recorded.') : dev.skills
              .filter((s) => s.name)
              .sort((a, b) => (b.level || 0) - (a.level || 0))
              .map((s) => `
                <div class="skill-bar-row">
                  <span class="name">${esc(s.name)}</span>
                  <div class="skill-bar-track"><div class="skill-bar-fill" style="width:${(s.level || 0) * 20}%"></div></div>
                  <span class="badge muted">${s.level || 0}/5</span>
                </div>
              `).join('')}
          </div>

          <div class="section">
            <h2>Projects</h2>
            ${dev.projects.length === 0 ? emptyBox('Not on any projects yet.') : dev.projects.filter((p) => p.id).map((p) => `
              <a href="#/projects/${p.id}" class="list-row">
                <span>${esc(p.name)}</span>
                <span class="badge">${esc(p.role || '')}</span>
              </a>
            `).join('')}
          </div>
        </div>

        <div>
          <div class="section">
            <h2>Collaborators (${dev.collaborators.filter((c) => c.id).length})</h2>
            ${dev.collaborators.filter((c) => c.id).length === 0 ? emptyBox('No collaborators yet.') : dev.collaborators.filter((c) => c.id).map((c) => `
              <a href="#/developers/${c.id}" class="list-row">
                <span>${esc(c.name)}</span>
                <span class="badge muted">${c.projectsTogether} shared project${c.projectsTogether === 1 ? '' : 's'}</span>
              </a>
            `).join('')}
          </div>

          <div class="section">
            <h2>Suggested next skills <span class="badge">2-hop network</span></h2>
            <div class="panel">
              ${recs.length === 0 ? emptyBox('No suggestions — this developer already knows everything their network knows!') : recs.map((r) => `
                <div class="recommend-row">
                  <div>
                    <div>${esc(r.skill)}</div>
                    <div class="recommend-meta">${esc(r.category)}</div>
                  </div>
                  <div class="recommend-meta">${r.recommenders} peer${r.recommenders === 1 ? '' : 's'} use it</div>
                </div>
              `).join('')}
            </div>
          </div>
        </div>
      </div>
    `,
  });
}

async function viewProjects() {
  await renderAsync({
    loadingHtml: pageShell('Projects', 'What the network is building.', skeletonGrid()),
    load: () => api('/projects'),
    render: (projects) => pageShell(
      'Projects',
      'What the network is building.',
      `<div class="grid">
        ${projects.map((p) => `
          <a href="#/projects/${p.id}" class="card">
            <div class="card-title-row">
              <div>
                <h3>${esc(p.name)}</h3>
                <p class="card-sub">${esc(p.domain)} · ${p.teamSize} on team · <span class="badge ${p.status === 'active' ? '' : 'muted'}">${esc(p.status)}</span></p>
              </div>
            </div>
            <div class="chip-row">
              ${p.requiredSkills.slice(0, 5).map((s) => `<span class="chip accent">${esc(s)}</span>`).join('')}
            </div>
          </a>
        `).join('')}
      </div>`
    ),
  });
}

async function viewProjectDetail(params) {
  await renderAsync({
    loadingHtml: pageShell('Loading…', '', '<div class="skeleton" style="height:120px"></div>'),
    load: () => api(`/projects/${params.id}`),
    render: (p) => `
      <a href="#/projects" class="back-link">← All projects</a>
      <div class="page-header">
        <h1>${esc(p.name)}</h1>
        <p>${esc(p.description)} · ${esc(p.domain)} · <span class="badge ${p.status === 'active' ? '' : 'muted'}">${esc(p.status)}</span></p>
      </div>

      <div class="two-col">
        <div>
          <div class="section">
            <h2>Required skills</h2>
            <div class="chip-row">
              ${p.requiredSkills.filter((s) => s.name).map((s) => `<span class="chip accent">${esc(s.name)}</span>`).join('')}
            </div>
          </div>
          <div class="section">
            <h2>Current team</h2>
            ${p.team.filter((t) => t.id).length === 0 ? emptyBox('No one staffed yet.') : p.team.filter((t) => t.id).map((t) => `
              <a href="#/developers/${t.id}" class="list-row">
                <span>${esc(t.name)}</span>
                <span class="badge muted">${esc(t.role || '')}</span>
              </a>
            `).join('')}
          </div>
        </div>
        <div>
          <div class="section">
            <h2>Team builder <span class="badge">graph query</span></h2>
            <div class="panel">
              <p style="margin-top:0;font-size:13px;color:var(--text-muted)">
                Finds developers who best cover this project's required skills, and the best complementary pair if no single person covers everything.
              </p>
              <button class="primary" id="run-team-builder">Find best-fit team</button>
              <div id="team-builder-result" style="margin-top:14px"></div>
            </div>
          </div>
        </div>
      </div>
    `,
  });

  const btn = document.getElementById('run-team-builder');
  if (btn) {
    btn.addEventListener('click', async () => {
      const out = document.getElementById('team-builder-result');
      out.innerHTML = '<div class="skeleton" style="height:60px"></div>';
      try {
        const result = await api(`/graph/team/${params.id}`);
        out.innerHTML = renderTeamBuilderResult(result);
      } catch (err) {
        out.innerHTML = errorBox(err.message);
      }
    });
  }
}

function renderTeamBuilderResult(result) {
  const single = result.individuals.find((i) => i.matchCount === result.required.length);
  let html = '';

  if (single) {
    html += `
      <div class="team-pair-card">
        <strong>${esc(single.name)}</strong> alone covers every required skill.
      </div>`;
  } else if (result.bestPair) {
    const complete = result.bestPair.missing.length === 0;
    html += `
      <div class="team-pair-card ${complete ? '' : 'incomplete'}">
        <div><strong>${esc(result.bestPair.a.name)}</strong> + <strong>${esc(result.bestPair.b.name)}</strong>
          ${result.pairProjectsTogether > 0 ? `<span class="badge">worked together before</span>` : ''}
        </div>
        <div style="margin-top:8px" class="chip-row">
          ${result.bestPair.covered.map((s) => `<span class="chip accent">${esc(s)}</span>`).join('')}
          ${result.bestPair.missing.map((s) => `<span class="chip missing-tag">missing: ${esc(s)}</span>`).join('')}
        </div>
      </div>`;
  } else {
    html += emptyBox('No developers in the network match any required skill.');
  }

  html += '<h2 style="margin-top:18px">All candidates</h2>';
  html += result.individuals.length === 0 ? emptyBox('No individual matches.') : result.individuals.map((i) => `
    <a href="#/developers/${i.id}" class="list-row">
      <span>${esc(i.name)}</span>
      <span class="badge">${i.matchCount}/${result.required.length} skills</span>
    </a>
  `).join('');

  return html;
}

async function viewSkills() {
  await renderAsync({
    loadingHtml: pageShell('Skill Map', 'Every skill in the network, grouped by category.', skeletonGrid()),
    load: () => api('/skills'),
    render: (skills) => {
      const byCategory = {};
      skills.forEach((s) => {
        byCategory[s.category] = byCategory[s.category] || [];
        byCategory[s.category].push(s);
      });
      return pageShell(
        'Skill Map',
        'Click a skill to explore what it connects to.',
        Object.entries(byCategory).map(([category, list]) => `
          <div class="section">
            <h2>${esc(category)}</h2>
            <div class="chip-row">
              ${list.map((s) => `<a href="#/skills/${encodeURIComponent(s.name)}" class="chip accent" style="cursor:pointer">${esc(s.name)} · ${s.developerCount}</a>`).join('')}
            </div>
          </div>
        `).join('')
      );
    },
  });
}

async function viewSkillNeighborhood(params) {
  await renderAsync({
    loadingHtml: pageShell(params.name, 'Related skills, up to 2 hops away.', skeletonGrid(4)),
    load: () => api(`/skills/${encodeURIComponent(params.name)}/neighborhood?hops=2`),
    render: (neighbors) => `
      <a href="#/skills" class="back-link">← Skill map</a>
      <div class="page-header">
        <h1>${esc(params.name)}</h1>
        <p>Skills connected to ${esc(params.name)} in the skill graph (RELATED_TO), within 2 hops.</p>
      </div>
      ${neighbors.length === 0 ? emptyBox('No related skills recorded yet.') : [1, 2].map((dist) => {
        const atDist = neighbors.filter((n) => n.distance === dist);
        if (atDist.length === 0) return '';
        return `
          <div class="section">
            <h2>${dist} hop${dist > 1 ? 's' : ''} away</h2>
            <div class="chip-row">
              ${atDist.map((n) => `<a href="#/skills/${encodeURIComponent(n.skill)}" class="chip">${esc(n.skill)} · ${n.developerCount} devs</a>`).join('')}
            </div>
          </div>`;
      }).join('')}
    `,
  });
}

async function viewPathFinder() {
  const devs = await api('/developers').catch(() => []);
  const options = devs.map((d) => `<option value="${d.id}">${esc(d.name)}</option>`).join('');

  setContent(pageShell(
    'Path Finder',
    'Degrees of separation between any two developers, via COLLABORATED_WITH — a variable-length shortest-path query.',
    `
    <div class="panel">
      <div class="toolbar">
        <select id="from-select"><option value="">From…</option>${options}</select>
        <select id="to-select"><option value="">To…</option>${options}</select>
        <button class="primary" id="find-path-btn">Find shortest path</button>
      </div>
      <div id="path-result"></div>
    </div>
    `
  ));

  document.getElementById('find-path-btn').addEventListener('click', async () => {
    const from = document.getElementById('from-select').value;
    const to = document.getElementById('to-select').value;
    const out = document.getElementById('path-result');
    if (!from || !to) {
      out.innerHTML = errorBox('Pick both a start and an end developer.');
      return;
    }
    out.innerHTML = '<div class="skeleton" style="height:50px;margin-top:14px"></div>';
    try {
      const result = await api(`/graph/path?from=${from}&to=${to}`);
      out.innerHTML = `
        <p style="margin-top:16px;font-size:13px;color:var(--text-muted)">${result.degrees} degree${result.degrees === 1 ? '' : 's'} of separation</p>
        <div class="path-chain">
          ${result.path.map((n, i) => `${i > 0 ? '<span class="path-arrow">→</span>' : ''}<a class="path-node" href="#/developers/${n.id}">${esc(n.name)}</a>`).join('')}
        </div>
      `;
    } catch (err) {
      out.innerHTML = err.status === 404
        ? emptyBox('These two developers are not connected through any chain of collaborations.')
        : errorBox(err.message);
    }
  });
}

function pageShell(title, subtitle, bodyHtml) {
  return `
    <div class="page-header">
      <h1>${esc(title)}</h1>
      ${subtitle ? `<p>${esc(subtitle)}</p>` : ''}
    </div>
    ${bodyHtml}
  `;
}

function debounce(fn, wait) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), wait);
  };
}

// ── 4. Router ──────────────────────────────────────────────────────────

const routes = [
  { pattern: /^\/developers\/([^/?]+)$/, view: (m, q) => viewDeveloperDetail({ id: decodeURIComponent(m[1]) }, q), nav: 'developers' },
  { pattern: /^\/developers$/, view: (m, q) => viewDevelopers({}, q), nav: 'developers' },
  { pattern: /^\/projects\/([^/?]+)$/, view: (m, q) => viewProjectDetail({ id: decodeURIComponent(m[1]) }, q), nav: 'projects' },
  { pattern: /^\/projects$/, view: (m, q) => viewProjects({}, q), nav: 'projects' },
  { pattern: /^\/skills\/([^/?]+)$/, view: (m, q) => viewSkillNeighborhood({ name: decodeURIComponent(m[1]) }, q), nav: 'skills' },
  { pattern: /^\/skills$/, view: (m, q) => viewSkills({}, q), nav: 'skills' },
  { pattern: /^\/path$/, view: (m, q) => viewPathFinder({}, q), nav: 'path' },
];

function parseHash() {
  const raw = window.location.hash.replace(/^#/, '') || '/developers';
  const [pathPart, queryPart] = raw.split('?');
  const query = {};
  if (queryPart) {
    new URLSearchParams(queryPart).forEach((v, k) => { query[k] = v; });
  }
  return { path: pathPart, query };
}

function setActiveNav(navKey) {
  document.querySelectorAll('.nav a').forEach((a) => {
    a.classList.toggle('active', a.dataset.nav === navKey);
  });
}

function router() {
  const { path, query } = parseHash();
  const match = routes.find((r) => r.pattern.test(path));
  if (!match) {
    setContent(emptyBox('Page not found.'));
    return;
  }
  setActiveNav(match.nav);
  match.view(path.match(match.pattern), query);
}

window.addEventListener('hashchange', router);
window.addEventListener('DOMContentLoaded', () => {
  router();
  checkDbHealth();
  setInterval(checkDbHealth, 30000);
});
