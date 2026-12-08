const storageKey = 'harvest-cart-v1';

function restore(storage) {
  try {
    const list = JSON.parse(storage.getItem(storageKey));
    if (!Array.isArray(list)) return [];
    return list.filter(row => row && typeof row.name === 'string' && typeof row.unit === 'string' &&
      typeof row.sku === 'string' && /^[a-z][a-z0-9-]{0,47}$/.test(row.sku) &&
      (row.spec === undefined || row.spec === null ||
        (typeof row.spec === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(row.spec))) &&
      Number.isInteger(row.quantity) && row.quantity >= 1 && row.quantity <= 300).slice(0,12)
      .map(row => ({...row,spec:row.spec ?? null}));
  } catch {
    return [];
  }
}

function defaultSpec(item) {
  const specs = Array.isArray(item.specs) ? item.specs : [];
  return specs[0] ?? null;
}

export function createCart(storage) {
  let rows = new Map(restore(storage).map(row => [row.sku,row]));
  const listeners = new Set();
  function write(next) {
    rows = next;
    const result = [...next.values()];
    try {
      storage.setItem(storageKey,JSON.stringify(result));
    } catch {
      // The open tab can still edit the cart when storage is unavailable.
    }
    for (const listener of listeners) listener(result.length);
  }
  return {
    selection() {
      return structuredClone([...rows.values()]);
    },
    count() {
      return rows.size;
    },
    quantity(sku) {
      return rows.get(sku)?.quantity ?? 0;
    },
    spec(sku) {
      return rows.get(sku)?.spec ?? null;
    },
    add(item) {
      if (rows.size === 12 && !rows.has(item.sku)) return false;
      const previous = rows.get(item.sku);
      const specDef = defaultSpec(item);
      const spec = previous?.spec ?? specDef?.id ?? null;
      const unit = previous?.unit ?? specDef?.unit ?? item.unit;
      const baseQuantity = specDef?.min ?? item.min;
      const quantity = Math.min(300,previous ? previous.quantity+1 : baseQuantity);
      write(new Map(rows).set(item.sku,{sku:item.sku,name:item.name,unit,quantity,spec}));
      return true;
    },
    set(sku,quantity) {
      if (!Number.isInteger(quantity) || quantity < 0 || quantity > 300 || !rows.has(sku)) return false;
      const next = new Map(rows);
      if (quantity === 0) next.delete(sku);
      else next.set(sku,{...next.get(sku),quantity});
      write(next);
      return true;
    },
    setSpec(sku,spec,unit) {
      const current = rows.get(sku);
      if (!current || typeof spec !== 'string' || !unit) return false;
      write(new Map(rows).set(sku,{...current,spec,unit}));
      return true;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
