import React, { useEffect, useMemo, useRef, useState } from 'react';
import { FiLayers, FiTag, FiChevronDown, FiCheck } from 'react-icons/fi';

/**
 * Main Category + Category filter rendered as two independent checkbox
 * dropdowns side by side. Changes fire immediately; all / none shortcuts
 * live inside each popover. Cascading rules are the same as before:
 * unchecking a main category hides its children from the Category list.
 */
const CategoryFilter = ({
  categories = [],
  mainCategories = [],
  selectedMainIds = null,
  selectedCatIds = null,
  onChange,
}) => {
  const hasUnassigned = useMemo(
    () => categories.some(c => !c.main_category_id),
    [categories]
  );
  const effectiveMains = useMemo(() => {
    const list = mainCategories.map(m => ({ ...m, _virtual: false }));
    if (hasUnassigned) list.push({ id: '__unassigned__', name: 'Uncategorized', color: '#64748b', _virtual: true });
    return list;
  }, [mainCategories, hasUnassigned]);

  const mainIds = selectedMainIds ?? effectiveMains.map(m => m.id);
  const catIds  = selectedCatIds ?? categories.map(c => c.id);

  const isMainChecked = (id) => mainIds.some(x => String(x) === String(id));
  const isCatChecked  = (id) => catIds.some(x => String(x) === String(id));

  const catsForMain = (mainId) => {
    if (mainId === '__unassigned__') return categories.filter(c => !c.main_category_id);
    return categories.filter(c => String(c.main_category_id) === String(mainId));
  };
  const visibleCats = useMemo(
    () => categories.filter(c => {
      const mid = c.main_category_id || '__unassigned__';
      return mainIds.some(id => String(id) === String(mid));
    }),
    [categories, mainIds]
  );

  const toggleMain = (mainId) => {
    const childIds = catsForMain(mainId).map(c => c.id);
    let newMains, newCats;
    if (isMainChecked(mainId)) {
      newMains = mainIds.filter(id => String(id) !== String(mainId));
      newCats  = catIds.filter(id => !childIds.some(cid => String(cid) === String(id)));
    } else {
      newMains = [...mainIds, mainId];
      newCats  = Array.from(new Set([...catIds, ...childIds]));
    }
    onChange?.({ mainIds: newMains, catIds: newCats });
  };
  const toggleCat = (catId) => {
    const next = isCatChecked(catId)
      ? catIds.filter(id => String(id) !== String(catId))
      : [...catIds, catId];
    onChange?.({ mainIds, catIds: next });
  };

  // "All / None" scoped to one popover: mains picker touches every main;
  // cats picker touches only the currently visible children.
  const mainsAll  = () => onChange?.({ mainIds: effectiveMains.map(m => m.id), catIds: categories.map(c => c.id) });
  const mainsNone = () => onChange?.({ mainIds: [], catIds: [] });
  const catsAll   = () => onChange?.({ mainIds, catIds: Array.from(new Set([...catIds, ...visibleCats.map(c => c.id)])) });
  const catsNone  = () => onChange?.({ mainIds, catIds: catIds.filter(id => !visibleCats.some(c => String(c.id) === String(id))) });

  return (
    <div className="cat-filter" style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 16 }}>
      <FilterDropdown
        icon={<FiLayers size={13} />}
        label="Main category"
        selectedCount={effectiveMains.filter(m => isMainChecked(m.id)).length}
        totalCount={effectiveMains.length}
        items={effectiveMains}
        isChecked={(it) => isMainChecked(it.id)}
        onToggle={(it) => toggleMain(it.id)}
        onAll={mainsAll}
        onNone={mainsNone}
      />
      <FilterDropdown
        icon={<FiTag size={13} />}
        label="Category"
        selectedCount={visibleCats.filter(c => isCatChecked(c.id)).length}
        totalCount={visibleCats.length}
        items={visibleCats}
        isChecked={(it) => isCatChecked(it.id)}
        onToggle={(it) => toggleCat(it.id)}
        onAll={catsAll}
        onNone={catsNone}
        emptyText="No categories under the selected main categories."
      />
    </div>
  );
};

function FilterDropdown({ icon, label, selectedCount, totalCount, items, isChecked, onToggle, onAll, onNone, emptyText }) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef(null);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e) => { if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false); };
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDoc); document.removeEventListener('keydown', onKey); };
  }, [open]);

  const summary = totalCount === 0
    ? '(none)'
    : selectedCount === totalCount
      ? `All (${totalCount})`
      : selectedCount === 0
        ? 'None'
        : `${selectedCount} of ${totalCount}`;

  return (
    <div ref={wrapRef} style={{ position: 'relative' }}>
      <button type="button" onClick={() => setOpen(v => !v)}
        style={{
          display: 'inline-flex', alignItems: 'center', gap: 8,
          padding: '8px 14px', borderRadius: 8,
          background: '#fff', border: '1px solid #cbd5e1',
          color: '#334155', fontSize: 13, fontWeight: 600, cursor: 'pointer',
          minWidth: 190,
        }}>
        <span style={{ color: '#64748b' }}>{icon}</span>
        {label}
        <span style={{ color: '#64748b', fontWeight: 500 }}>· {summary}</span>
        <FiChevronDown size={14} style={{ marginLeft: 'auto', transform: open ? 'rotate(180deg)' : 'none', transition: 'transform 0.15s', color: '#94a3b8' }} />
      </button>
      {open && (
        <div style={{
          position: 'absolute', top: 'calc(100% + 6px)', left: 0, zIndex: 20,
          background: '#fff', border: '1px solid #cbd5e1', borderRadius: 10,
          boxShadow: '0 10px 30px -10px rgba(15,23,42,0.25)',
          padding: 8, minWidth: 260, maxHeight: 320, overflowY: 'auto',
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '4px 6px 8px', borderBottom: '1px solid #f1f5f9', marginBottom: 4 }}>
            <span style={{ fontSize: 11, fontWeight: 700, color: '#64748b', textTransform: 'uppercase', letterSpacing: 0.4 }}>{label}</span>
            <span style={{ display: 'flex', gap: 8 }}>
              <button type="button" onClick={onAll} style={linkBtn}>All</button>
              <button type="button" onClick={onNone} style={linkBtn}>None</button>
            </span>
          </div>
          {items.length === 0 ? (
            <div style={{ padding: '14px 10px', fontSize: 12, color: '#94a3b8', fontStyle: 'italic', textAlign: 'center' }}>
              {emptyText || '(none)'}
            </div>
          ) : items.map(it => {
            const on = isChecked(it);
            const color = it.color || '#64748b';
            return (
              <button key={it.id} type="button" onClick={() => onToggle(it)}
                style={{
                  display: 'flex', alignItems: 'center', gap: 10, width: '100%',
                  padding: '7px 8px', borderRadius: 6,
                  background: 'transparent', border: 'none', cursor: 'pointer', textAlign: 'left',
                }}
                onMouseEnter={e => e.currentTarget.style.background = '#f8fafc'}
                onMouseLeave={e => e.currentTarget.style.background = 'transparent'}>
                <span style={{
                  width: 16, height: 16, borderRadius: 4,
                  background: on ? color : '#fff',
                  border: `1.5px solid ${on ? color : '#cbd5e1'}`,
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  flexShrink: 0,
                }}>
                  {on && <FiCheck size={12} color="#fff" strokeWidth={3} />}
                </span>
                <span style={{ width: 8, height: 8, borderRadius: '50%', background: color, flexShrink: 0 }} />
                <span style={{ fontSize: 13, color: '#0f172a', fontWeight: on ? 600 : 500 }}>{it.name}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

const linkBtn = {
  fontSize: 11, color: '#2563eb', background: 'transparent',
  border: 'none', cursor: 'pointer', fontWeight: 600, padding: '2px 4px',
};

export default CategoryFilter;
