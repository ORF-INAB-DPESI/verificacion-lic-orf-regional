/* ORF: complemento de resolución de conflictos.
 * Cargar DESPUÉS de app_ORF_Presencia.js. No cambia credenciales ni Code.gs.
 * No escribe en Drive hasta que el usuario elija conservar sus cambios.
 */
(function () {
  'use strict';
  const $ = (tag, text, css) => {
    const e = document.createElement(tag);
    if (text !== undefined) e.textContent = String(text);
    if (css) e.style.cssText = css;
    return e;
  };
  const state = { region: '', busy: false, displayed: '', ignored: new Set() };
  const baseButton = 'padding:9px 12px;border:0;border-radius:7px;cursor:pointer;font-weight:600;';
  const safe = v => v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
  const fieldsExcluded = new Set(['id', 'regionId', 'year', 'correlativo', 'no', '_rev', 'baseRev', 'updatedAt', '_deleted']);
  function currentRegion() {
    return typeof currentSession !== 'undefined' && currentSession.authenticated ? currentSession.regionId : '';
  }
  function conflicts() {
    const r = currentRegion();
    if (!r || typeof conflictedDraftKeysByRegion === 'undefined') return [];
    const c = conflictedDraftKeysByRegion[r];
    if (!c) return [];
    return [1, 2].flatMap(m => Array.from(c['mod' + m] || []).map(key => ({ mod: m, key, region: r })));
  }
  function keyFor(mod, row) { return mod === 1 ? getMod1MergeKey(row) : getMod2MergeKey(row); }
  function localArray(mod) { return mod === 1 ? appState.mod1Licenses : appState.mod2Licenses; }
  function findLocal(c) { return localArray(c.mod).find(row => row.regionId === c.region && keyFor(c.mod, row) === c.key); }
  function nameOf(c, row) {
    if (c.mod === 1 && row) return 'Licencia ' + safe(row.correlativo) + '-' + safe(row.year) + (row.no ? ' (No. ' + row.no + ')' : '');
    if (c.mod === 2 && row) return 'Registro ' + safe(row.no) + ' / Resolución ' + safe(row.resolucion);
    return 'Registro ' + c.key;
  }
  async function cloudRecord(c) {
    const base = appState.cloudConfig && appState.cloudConfig.gasWebhookUrl;
    if (!base) throw new Error('Falta la URL de Google Apps Script');
    const url = base + '?action=GET_CLOUD_STATE&regionId=' + encodeURIComponent(c.region) + '&t=' + Date.now();
    const response = await fetch(url, { cache: 'no-store' });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const data = await response.json();
    if (!data || !data.ok || !data.cloudState) throw new Error(data && data.error || 'Respuesta inválida');
    const rows = (data.cloudState[c.mod === 1 ? 'mod1ByRegion' : 'mod2ByRegion'] || {})[c.region] || [];
    return rows.find(row => keyFor(c.mod, row) === c.key) || null;
  }
  function removeConflict(c) {
    const set = conflictedDraftKeysByRegion[c.region]['mod' + c.mod];
    set.delete(c.key);
    if (typeof dirtyMod1KeysByRegion !== 'undefined') {
      const dirty = (c.mod === 1 ? dirtyMod1KeysByRegion : dirtyMod2KeysByRegion)[c.region];
      if (dirty) dirty.delete(c.key);
    }
  }
  function refresh() {
    if (typeof saveStateToStorage === 'function') saveStateToStorage();
    if (typeof renderModule1Table === 'function' && currentSession.activeModule === 1) renderModule1Table();
    if (typeof renderModule2Table === 'function' && currentSession.activeModule === 2) renderModule2Table();
    if (typeof setDraftSyncStatusBadge === 'function') {
      const remaining = conflicts().length;
      setDraftSyncStatusBadge(remaining ? 'error' : 'pending', remaining ? '⚠️ Conflictos pendientes: ' + remaining : '📝 Revisar estado de guardado');
    }
  }
  let overlay;
  function close() { if (overlay) overlay.remove(); overlay = null; state.displayed = ''; }
  function addButton(parent, text, bg, handler) {
    const btn = $('button', text, baseButton + 'background:' + bg + ';color:white;');
    btn.type = 'button'; btn.onclick = handler; parent.appendChild(btn); return btn;
  }
  async function openConflict(c) {
    if (state.busy || !currentRegion() || c.region !== currentRegion()) return;
    state.busy = true;
    const local = findLocal(c);
    if (!local) { state.busy = false; return; }
    close(); state.displayed = c.mod + ':' + c.key;
    overlay = $('div', undefined, 'position:fixed;inset:0;background:#0009;z-index:20000;display:flex;align-items:center;justify-content:center;padding:14px;');
    const box = $('section', undefined, 'background:#fff;color:#24313a;border-radius:13px;padding:22px;max-width:900px;width:100%;max-height:90vh;overflow:auto;box-shadow:0 14px 45px #0004;font:14px Arial,sans-serif;');
    overlay.appendChild(box);
    box.appendChild($('h2', '⚠️ Conflicto de información detectado', 'margin:0 0 12px;color:#8c4b00;'));
    box.appendChild($('p', 'La versión de este registro cambió en Google Drive mientras estabas trabajando. Puede ser otro usuario o una sincronización anterior.'));
    box.appendChild($('p', 'Registro: ' + nameOf(c, local), 'font-weight:bold;'));
    const info = $('p', 'Consultando versión actual de Google Drive...'); box.appendChild(info);
    const actions = $('div', undefined, 'display:flex;gap:9px;flex-wrap:wrap;margin-top:18px;'); box.appendChild(actions);
    addButton(actions, 'Cerrar sin descartar cambios', '#667085', () => { state.ignored.add(state.displayed); close(); });
    document.body.appendChild(overlay);
    try {
      const remote = await cloudRecord(c);
      if (!overlay) return;
      info.textContent = remote ? 'Compara los campos antes de elegir qué versión conservar.' : 'El registro no existe actualmente en Drive. No se puede resolver automáticamente; conserva una copia local.';
      if (!remote) return;
      const table = $('table', undefined, 'width:100%;border-collapse:collapse;table-layout:fixed;word-break:break-word;');
      const head = $('tr'); ['Campo', 'Tus cambios', 'Google Drive'].forEach(x => { const th = $('th', x, 'padding:9px;border:1px solid #ddd;background:#eef3f2;text-align:left;'); head.appendChild(th); }); table.appendChild(head);
      const keys = [...new Set([...Object.keys(local), ...Object.keys(remote)])].filter(k => !fieldsExcluded.has(k) && safe(local[k]) !== safe(remote[k]));
      if (!keys.length) { info.textContent = 'No se encontraron diferencias en los campos visibles. Puedes conservar la versión de Drive.'; }
      keys.forEach(k => {
        const tr = $('tr'); [k, safe(local[k]), safe(remote[k])].forEach(v => tr.appendChild($('td', v, 'padding:9px;border:1px solid #ddd;vertical-align:top;'))); table.appendChild(tr);
      });
      box.insertBefore(table, actions);
      addButton(actions, 'Conservar Google Drive', '#237b50', () => {
        // Se descartan SOLO los campos editables del registro seleccionado.
        const target = findLocal(c); if (!target) return;
        Object.keys(target).forEach(k => { if (!['id','regionId','no','year','correlativo','resolucion'].includes(k) && !(k in remote)) delete target[k]; });
        Object.assign(target, remote, { id: target.id });
        removeConflict(c); refresh(); close();
      });
      addButton(actions, 'Conservar mis cambios', '#165d9e', async () => {
        if (!window.confirm('Esto reemplazará la versión actual del registro en Drive. ¿Deseas continuar?')) return;
        const target = findLocal(c); if (!target) return;
        target._rev = Number(remote._rev || 0);
        conflictedDraftKeysByRegion[c.region]['mod' + c.mod].delete(c.key);
        if (c.mod === 1) markDirtyMod1(target); else markDirtyMod2(target);
        close();
        const res = await pushRegionDraftToCloud(c.region);
        if (!res || !res.ok || conflicts().some(x => x.key === c.key && x.mod === c.mod)) {
          alert('No se pudo confirmar el cambio. La versión pudo cambiar otra vez. Revisa el conflicto.');
        } else { refresh(); }
      });
      addButton(actions, 'Copiar mis datos para revisión', '#986800', async () => {
        const text = 'Registro: ' + nameOf(c, local) + '\n' + JSON.stringify(local, null, 2);
        try { await navigator.clipboard.writeText(text); alert('Datos copiados. Puedes revisarlos antes de resolver.'); }
        catch (e) { alert('No fue posible copiar automáticamente. Conserva esta ventana abierta para consultar los datos.'); }
      });
    } catch (e) { info.textContent = 'No se pudo consultar Drive: ' + e.message + '. Tus cambios locales no se modificaron.'; }
    finally { state.busy = false; }
  }
  function check() {
    if (!currentRegion()) { if (overlay) close(); return; }
    const all = conflicts();
    const next = all.find(c => !state.ignored.has(c.mod + ':' + c.key));
    if (!overlay && next && !state.busy) openConflict(next);
    if (!all.length) state.ignored.clear();
  }
  // Al cerrar se mantiene el conflicto pendiente; el aviso no borra datos.
  setInterval(check, 1800);
  window.ORFRevisarConflictos = () => { state.ignored.clear(); check(); };
})();
