// ═══════════════════════════════════════════════════════════════
// AUDITORÍA DE REGISTROS HUÉRFANOS
// Detecta registros de clase que ya no tienen sentido en reportes:
//   1) inst_id que ya no existe en `instructores` (instructor eliminado)
//   2) clase que ya no aparece en el horario de ningún instructor
//      activo NI en ningún salón (se dejó de impartir / se renombró)
// No borra nada automáticamente: solo agrupa y deja revisar antes
// de eliminar, grupo por grupo o todo junto.
// ═══════════════════════════════════════════════════════════════

function auditoriaCalcular() {
  const clasesEnUso = new Set();
  instructoresActivos().forEach(i => (i.horario || []).forEach(h => clasesEnUso.add(_normClase(h.clase))));
  salones.forEach(s => (s.clases || []).forEach(c => clasesEnUso.add(_normClase(c))));

  const porInst = {};   // instId inexistente → grupo
  const porClase = {};  // clase normalizada → grupo

  registros.forEach(r => {
    const instId = r.inst_id;
    const instExiste = instructores.some(i => String(i.id) === String(instId));

    if (!instExiste) {
      const k = String(instId);
      if (!porInst[k]) porInst[k] = { instId, count: 0, fechaMin: null, fechaMax: null, clases: new Set(), ids: [] };
      const g = porInst[k];
      g.count++; g.ids.push(r.id); g.clases.add(r.clase || '?');
      if (!g.fechaMin || (r.fecha || '') < g.fechaMin) g.fechaMin = r.fecha || '';
      if (!g.fechaMax || (r.fecha || '') > g.fechaMax) g.fechaMax = r.fecha || '';
      return; // ya contado aquí, no lo dupliques en el grupo de clases
    }

    const cn = _normClase(r.clase);
    if (cn && !clasesEnUso.has(cn)) {
      if (!porClase[cn]) porClase[cn] = { clase: r.clase, count: 0, fechaMin: null, fechaMax: null, instNombres: new Set(), ids: [] };
      const g = porClase[cn];
      g.count++; g.ids.push(r.id);
      const inst = instructores.find(i => String(i.id) === String(instId));
      if (inst) g.instNombres.add(inst.nombre);
      if (!g.fechaMin || (r.fecha || '') < g.fechaMin) g.fechaMin = r.fecha || '';
      if (!g.fechaMax || (r.fecha || '') > g.fechaMax) g.fechaMax = r.fecha || '';
    }
  });

  return {
    totalRegistros: registros.length,
    totalClases: new Set(registros.map(r => _normClase(r.clase))).size,
    totalInstructoresRef: new Set(registros.map(r => String(r.inst_id))).size,
    gruposInst: Object.values(porInst).sort((a, b) => b.count - a.count),
    gruposClase: Object.values(porClase).sort((a, b) => b.count - a.count),
  };
}

// ── Clases registradas dos veces (antes de que cada clase tuviera un solo id; ver idDeClase en app.js) ──
// Cuenta impartidas, suplencias y faltas de clase (las faltas repetidas también suman doble en los reportes).
const _audCuenta = r => r && !r.ger_id && r.tipo !== 'falta' && (r.estado === 'ok' || r.estado === 'sub' || r.estado === 'falta') && r.fecha;
function auditoriaDuplicados() {
  const grupos = {};
  registros.forEach(r => {
    if (!_audCuenta(r)) return;
    const k = claveDeRegistro(r);
    (grupos[k] = grupos[k] || []).push(r);
  });
  return Object.values(grupos).filter(g => g.length > 1).map(g => {
    // recomendado: el que tiene bien el día de la semana; entre esos, el de coordinación; y el más reciente
    const t = r => parseInt(r.updatedAt) || 0;
    const orden = g.slice().sort((a, b) => (t(b) - t(a)) || (Number(b.id) - Number(a.id)));
    const diaOk = orden.filter(r => !r.dia || r.dia === _audDiaDe(r.fecha));
    const base = diaOk.length ? diaOk : orden;
    const rec = base.find(_esDeCoord) || base[0];
    return { regs: orden, recomendado: rec };
  }).sort((a, b) => String(b.regs[0].fecha).localeCompare(String(a.regs[0].fecha)));
}
function _audOrigen(r) {
  const o = r.estimado ? 'estimado' : r.tipo === 'recorrido' ? 'recorrido de coordinación' : r.captura_por === 'inst' ? 'captura del profesor' : r.captura_por === 'coord' ? 'registro de coordinación' : '';
  const t = parseInt(r.updatedAt) > 1e11 ? new Date(parseInt(r.updatedAt)) : null;
  return [o, t ? 'guardado ' + t.toLocaleString('es-MX', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : ''].filter(Boolean).join(' · ');
}
// Deja solo el registro elegido; el número del profesor de los demás se copia a él (asis_prof)
function dejarSoloRegistro(id) {
  const r = registros.find(x => String(x.id) === String(id)); if (!r) return;
  const k = claveDeRegistro(r);
  const otros = registros.filter(x => x !== r && _audCuenta(x) && claveDeRegistro(x) === k);
  if (!otros.length) { renderAuditoria(); return; }
  otros.forEach(o => { if ((r.asis_prof === undefined || r.asis_prof === null) && o.captura_por === 'inst') { r.asis_prof = parseInt(o.asistentes) || 0; if (o.asis_prof_nota) r.asis_prof_nota = o.asis_prof_nota; } });
  r.updatedAt = Date.now();
  _eliminarRegistrosPorId(otros.map(o => o.id));
  registrarLog('sistema', `Auditoría: clase registrada dos veces — ${r.clase} ${r.fecha} ${r.hora}: se dejó ${r.asistentes} asistentes, se quitaron ${otros.length}`);
  showToast(`Listo: ${r.clase} queda con ${r.asistentes} asistentes`, 'ok');
  renderAuditoria();
}
function dejarRecomendadosDuplicados() {
  const ds = auditoriaDuplicados(); if (!ds.length) return;
  const n = ds.reduce((a, d) => a + d.regs.length - 1, 0);
  if (!confirm(`¿Quitar ${n} registro(s) repetido(s)? En cada clase se queda el recomendado (el de coordinación más reciente).\n\nEsta acción no se puede deshacer.`)) return;
  ds.forEach(d => {
    const r = d.recomendado;
    d.regs.forEach(o => { if (o !== r && (r.asis_prof === undefined || r.asis_prof === null) && o.captura_por === 'inst') r.asis_prof = parseInt(o.asistentes) || 0; });
    r.updatedAt = Date.now();
  });
  _eliminarRegistrosPorId(ds.flatMap(d => d.regs.filter(o => o !== d.recomendado).map(o => o.id)));
  registrarLog('sistema', `Auditoría: quitados ${n} registro(s) de clases registradas dos veces`);
  showToast(`${n} registro(s) repetido(s) quitado(s)`, 'ok');
  renderAuditoria();
}
function _renderDuplicados() {
  const el = document.getElementById('aud-dup-body'); if (!el) return;
  const ds = auditoriaDuplicados();
  if (!ds.length) { el.innerHTML = '<div class="empty">No hay clases registradas dos veces.</div>'; return; }
  const inst = id => { const i = instructores.find(x => String(x.id) === String(id)); return i ? i.nombre : 'ID ' + id; };
  const extra = ds.reduce((a, d) => a + d.regs.filter(o => o !== d.recomendado).reduce((b, o) => b + (parseInt(o.asistentes) || 0), 0), 0);
  el.innerHTML = `<div style="display:flex;justify-content:space-between;align-items:center;gap:.6rem;flex-wrap:wrap;margin-bottom:.5rem">
      <div style="font-size:.75rem;color:var(--txt2)">${ds.length} clase(s) · ${extra} asistentes de más</div>
      <button class="btn bd" onclick="dejarRecomendadosDuplicados()">Dejar el recomendado en todas</button></div>` +
    ds.map(d => `<div class="rec-card" style="margin-bottom:.5rem">
      <div style="font-weight:700">${_audEsc(d.regs[0].clase)} · ${_audFecha(d.regs[0].fecha)} ${_audEsc(d.regs[0].hora || '')} <span style="color:var(--txt3);font-weight:400;font-size:.72rem">${_audEsc(inst(d.regs[0].inst_id))}</span></div>
      ${d.regs.map(o => `<div style="display:flex;justify-content:space-between;align-items:center;gap:.6rem;margin-top:.35rem;flex-wrap:wrap">
        <div style="font-size:.74rem"><b>${parseInt(o.asistentes) || 0} asistentes</b> <span style="color:var(--txt3)">· ${o.estado === 'sub' ? 'suplencia' : o.estado === 'falta' ? 'falta' : 'impartida'} ·${o.dia && o.dia !== _audDiaDe(o.fecha) ? ' dice ' + _audEsc(o.dia) + ' ·' : ''} ${_audEsc(_audOrigen(o))}</span>${o === d.recomendado ? ' <span style="color:var(--neon);font-size:.7rem">(recomendado)</span>' : ''}</div>
        <button class="btn" style="font-size:.72rem;padding:.25rem .6rem" onclick="dejarSoloRegistro('${_audEsc(String(o.id))}')">Dejar solo este</button></div>`).join('')}
    </div>`).join('');
}

// ── Día de la semana que no coincide con la fecha ──────────────────
// Recorridos y capturas viejas (antes de que el recorrido tomara la fecha elegida) guardaron la clase
// de un día con la fecha de otro: p. ej. las clases del miércoles con fecha del martes. No se emparejan
// con su horario y sus asistentes se suman de más. Para cada uno:
//  · si esa misma clase ya está registrada con el día correcto (esa misma fecha, o el día correcto más
//    cercano antes o después) → se quita;
//  · si no, se corrige el día para que coincida con la fecha (la clase se conserva).
function _audDiaDe(f) {
  const m = String(f || '').match(/^(\d{4})-(\d{2})-(\d{2})$/); if (!m) return '';
  return DIAS[(new Date(+m[1], +m[2] - 1, +m[3]).getDay() + 6) % 7];
}
function _audMasDias(f, n) {
  const [y, m, d] = f.split('-').map(Number); const x = new Date(y, m - 1, d + n);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
}
function auditoriaDiaFecha() {
  const porClave = new Map();
  registros.forEach(r => { if (_audCuenta(r) && r.dia === _audDiaDe(r.fecha)) porClave.set(claveDeRegistro(r), r); });
  return registros.filter(r => _audCuenta(r) && r.dia && DIAS.includes(r.dia) && _audDiaDe(r.fecha) && r.dia !== _audDiaDe(r.fecha)).map(r => {
    const iDia = DIAS.indexOf(r.dia), iFecha = DIAS.indexOf(_audDiaDe(r.fecha));
    const antes = _audMasDias(r.fecha, -(((iFecha - iDia) % 7 + 7) % 7)), despues = _audMasDias(r.fecha, ((iDia - iFecha) % 7 + 7) % 7);
    const ya = [r.fecha, antes, despues].map(f => porClave.get(claveClase(r.inst_id, r.clase, r.hora, f))).find(Boolean) || null;
    return { reg: r, accion: ya ? 'quitar' : 'dia', yaRegistrado: ya, diaCorrecto: _audDiaDe(r.fecha) };
  }).sort((a, b) => String(b.reg.fecha).localeCompare(String(a.reg.fecha)));
}
function _aplicarDiaFecha(lista) {
  const quitar = lista.filter(x => x.accion === 'quitar').map(x => x.reg.id);
  const ajustar = lista.filter(x => x.accion === 'dia');
  ajustar.forEach(x => { x.reg.dia = x.diaCorrecto; x.reg.updatedAt = Date.now(); });
  if (quitar.length) _eliminarRegistrosPorId(quitar);          // guarda, sube y redibuja
  else if (typeof renderAll === 'function') renderAll();
  return { quitados: quitar.length, ajustados: ajustar.length };
}
function corregirDiaFecha(id) {
  const x = auditoriaDiaFecha().find(o => String(o.reg.id) === String(id)); if (!x) return;
  const desc = `${x.reg.clase} ${x.reg.fecha} ${x.reg.hora}`;
  _aplicarDiaFecha([x]);
  registrarLog('sistema', `Auditoría: día que no coincide con la fecha — ${desc}: ${x.accion === 'quitar' ? 'quitado (ya estaba registrada el ' + x.yaRegistrado.fecha + ')' : 'día corregido a ' + x.diaCorrecto}`);
  showToast(x.accion === 'quitar' ? 'Registro quitado' : `Día corregido a ${x.diaCorrecto}`, 'ok');
  renderAuditoria();
}
function corregirTodosDiaFecha() {
  const l = auditoriaDiaFecha(); if (!l.length) return;
  const q = l.filter(x => x.accion === 'quitar').length, a = l.length - q;
  if (!confirm(`¿Corregir ${l.length} registro(s) con el día equivocado?\n\n· ${q} se quitan: esa clase ya está registrada en el día correcto.\n· ${a} se quedan con el día corregido según su fecha.\n\nEsta acción no se puede deshacer.`)) return;
  const n = _aplicarDiaFecha(l);
  registrarLog('sistema', `Auditoría: día que no coincide con la fecha — ${n.quitados} quitado(s), ${n.ajustados} con el día corregido`);
  showToast(`${n.quitados} quitado(s) · ${n.ajustados} corregido(s)`, 'ok');
  renderAuditoria();
}
function _renderDiaFecha() {
  const el = document.getElementById('aud-dia-body'); if (!el) return;
  const l = auditoriaDiaFecha();
  if (!l.length) { el.innerHTML = '<div class="empty">Todos los registros tienen el día que corresponde a su fecha.</div>'; return; }
  const inst = id => { const i = instructores.find(x => String(x.id) === String(id)); return i ? i.nombre : 'ID ' + id; };
  const q = l.filter(x => x.accion === 'quitar');
  const extra = q.reduce((a, x) => a + (parseInt(x.reg.asistentes) || 0), 0);
  el.innerHTML = `<div style="display:flex;justify-content:space-between;align-items:center;gap:.6rem;flex-wrap:wrap;margin-bottom:.5rem">
      <div style="font-size:.75rem;color:var(--txt2)">${l.length} registro(s) · ${q.length} repetido(s) con ${extra} asistentes de más · ${l.length - q.length} con el día por corregir</div>
      <button class="btn bd" onclick="corregirTodosDiaFecha()">Corregir todos</button></div>` +
    l.map(x => { const r = x.reg; return `<div class="rec-card" style="margin-bottom:.5rem;display:flex;justify-content:space-between;align-items:center;gap:.6rem;flex-wrap:wrap">
      <div><div style="font-weight:700">${_audEsc(r.clase)} · ${_audFecha(r.fecha)} ${_audEsc(r.hora || '')} <span style="color:var(--txt3);font-weight:400;font-size:.72rem">${_audEsc(inst(r.inst_id))}</span></div>
        <div style="font-size:.72rem;color:var(--txt2);margin-top:1px">Dice ${_audEsc(r.dia)}, pero el ${_audFecha(r.fecha)} fue ${_audEsc(x.diaCorrecto)} · ${parseInt(r.asistentes) || 0} asistentes</div>
        <div style="font-size:.7rem;color:var(--txt3);margin-top:1px">${x.accion === 'quitar' ? `La clase del ${_audEsc(r.dia)} ya está registrada el ${_audFecha(x.yaRegistrado.fecha)} (${parseInt(x.yaRegistrado.asistentes) || 0} asistentes): se quita este` : `No hay otro registro de esa clase: se corrige el día a ${_audEsc(x.diaCorrecto)}`}</div></div>
      <button class="btn" style="font-size:.72rem;padding:.25rem .6rem" onclick="corregirDiaFecha('${_audEsc(String(r.id))}')">${x.accion === 'quitar' ? 'Quitar' : 'Corregir día'}</button></div>`; }).join('');
}

function _audEsc(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function _audFecha(f) { return f ? f.split('-').reverse().join('/') : '—'; }

function abrirAuditoria() {
  document.getElementById('m-auditoria').classList.add('on');
  renderAuditoria();
}

function renderAuditoria() {
  const d = auditoriaCalcular();
  const totalHuerfanos = d.gruposInst.reduce((a, g) => a + g.count, 0) + d.gruposClase.reduce((a, g) => a + g.count, 0);

  document.getElementById('aud-resumen').innerHTML = `
    <div class="rec-card" style="text-align:center;padding:.6rem"><div class="klbl">Total registros</div><div style="font-family:'Bebas Neue',sans-serif;font-size:1.5rem;color:var(--neon)">${d.totalRegistros}</div></div>
    <div class="rec-card" style="text-align:center;padding:.6rem"><div class="klbl">Clases distintas</div><div style="font-family:'Bebas Neue',sans-serif;font-size:1.5rem;color:var(--txt)">${d.totalClases}</div></div>
    <div class="rec-card" style="text-align:center;padding:.6rem"><div class="klbl">Instructores referenciados</div><div style="font-family:'Bebas Neue',sans-serif;font-size:1.5rem;color:var(--txt)">${d.totalInstructoresRef}</div></div>
    <div class="rec-card" style="text-align:center;padding:.6rem;border-color:${totalHuerfanos>0?'var(--red)':'var(--border)'}"><div class="klbl">Registros huérfanos</div><div style="font-family:'Bebas Neue',sans-serif;font-size:1.5rem;color:${totalHuerfanos>0?'var(--red2)':'var(--neon)'}">${totalHuerfanos}</div></div>
  `;

  document.getElementById('aud-todo-wrap').style.display = totalHuerfanos > 0 ? 'block' : 'none';

  _renderDiaFecha();
  _renderDuplicados();
  const bodyInst = document.getElementById('aud-inst-body');
  bodyInst.innerHTML = d.gruposInst.length === 0
    ? '<div class="empty">Ningún registro apunta a un instructor inexistente.</div>'
    : d.gruposInst.map(g => {
        const claseList = [...g.clases].slice(0, 5).join(', ') + (g.clases.size > 5 ? ` +${g.clases.size - 5} más` : '');
        return `<div class="rec-card" style="margin-bottom:.5rem">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:.6rem;flex-wrap:wrap">
            <div>
              <div style="font-weight:700">ID de instructor ${_audEsc(g.instId)} <span style="color:var(--txt3);font-weight:400;font-size:.7rem">(ya no existe)</span></div>
              <div style="font-size:.72rem;color:var(--txt2);margin-top:1px">${g.count} registro(s) · ${_audFecha(g.fechaMin)} – ${_audFecha(g.fechaMax)}</div>
              <div style="font-size:.68rem;color:var(--txt3);margin-top:1px">Clases: ${_audEsc(claseList)}</div>
            </div>
            <button class="btn bd" data-ids="${g.ids.join(',')}" data-label="${_audEsc('instructor eliminado (ID ' + g.instId + ')')}" onclick="eliminarGrupoAuditoria(this)">Eliminar ${g.count}</button>
          </div>
        </div>`;
      }).join('');

  const bodyClase = document.getElementById('aud-clase-body');
  bodyClase.innerHTML = d.gruposClase.length === 0
    ? '<div class="empty">Todas las clases registradas siguen asignadas a un profesor o salón.</div>'
    : d.gruposClase.map(g => {
        const instList = [...g.instNombres].slice(0, 4).join(', ') + (g.instNombres.size > 4 ? ` +${g.instNombres.size - 4} más` : '');
        return `<div class="rec-card" style="margin-bottom:.5rem">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:.6rem;flex-wrap:wrap">
            <div>
              <div style="font-weight:700">${_audEsc(g.clase)} <span style="color:var(--txt3);font-weight:400;font-size:.7rem">(sin profesor ni salón)</span></div>
              <div style="font-size:.72rem;color:var(--txt2);margin-top:1px">${g.count} registro(s) · ${_audFecha(g.fechaMin)} – ${_audFecha(g.fechaMax)}</div>
              <div style="font-size:.68rem;color:var(--txt3);margin-top:1px">Impartida por: ${_audEsc(instList) || '—'}</div>
            </div>
            <button class="btn bd" data-ids="${g.ids.join(',')}" data-label="${_audEsc('clase "' + g.clase + '"')}" onclick="eliminarGrupoAuditoria(this)">Eliminar ${g.count}</button>
          </div>
        </div>`;
      }).join('');
}

function _eliminarRegistrosPorId(ids) {
  const idSet = new Set(ids.map(Number));
  if (typeof marcarBorrado === 'function') marcarBorrado('registros', registros.filter(r => idSet.has(parseInt(r.id))).map(r => r.id));
  registros = registros.filter(r => !idSet.has(parseInt(r.id)));
  if (typeof guardarLocal === 'function') guardarLocal();
  if (typeof renderAll === 'function') renderAll();
  if (typeof renderHistorial === 'function' && document.getElementById('v-historial')?.classList.contains('on')) renderHistorial();
  if (typeof sincronizarFirebase === 'function') setTimeout(sincronizarFirebase, 800);
}

function eliminarGrupoAuditoria(btn) {
  const ids = (btn.dataset.ids || '').split(',').filter(Boolean).map(Number);
  const label = btn.dataset.label || 'este grupo';
  if (ids.length === 0) return;
  if (!confirm(`¿Eliminar ${ids.length} registro(s) de ${label}?\n\nEsta acción no se puede deshacer.`)) return;
  _eliminarRegistrosPorId(ids);
  registrarLog('sistema', `Auditoría: eliminados ${ids.length} registro(s) huérfano(s) — ${label}`);
  showToast(`${ids.length} registro(s) eliminado(s)`, 'ok');
  renderAuditoria();
}

function eliminarTodosHuerfanos() {
  const d = auditoriaCalcular();
  const ids = [...d.gruposInst.flatMap(g => g.ids), ...d.gruposClase.flatMap(g => g.ids)];
  if (ids.length === 0) return;
  if (!confirm(`¿Eliminar los ${ids.length} registro(s) huérfano(s) detectados (todos los grupos)?\n\nEsta acción no se puede deshacer.`)) return;
  _eliminarRegistrosPorId(ids);
  registrarLog('sistema', `Auditoría: eliminados ${ids.length} registro(s) huérfano(s) (todos los grupos)`);
  showToast(`${ids.length} registro(s) eliminado(s)`, 'ok');
  renderAuditoria();
}
