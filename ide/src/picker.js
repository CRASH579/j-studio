// Shared picker for opening and creating songs and choosing sounds.
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

let active = null;

// rows(query) -> [{ label, detail?, error?, run? }]. `prompt` replaces the `>`. `onEnter(query)` runs when
// Enter is pressed with no row to pick. Esc or a click outside closes it.
export function openPicker({ prompt = '>', rows, onEnter }) {
  const ret = document.activeElement;
  let items = [];
  let index = 0;
  const box = $('pal');
  const input = $('palq');
  const render = () => {
    items = rows(input.value);
    const pickable = items.filter((x) => x.run);
    index = Math.min(index, Math.max(0, pickable.length - 1));
    let k = -1;
    $('pallist').innerHTML = items
      .map((x) => {
        if (x.run) k++;
        const cls = `pi-row${x.error ? ' err' : ''}${x.run && k === index ? ' on' : ''}`;
        return `<div class="${cls}"${x.run ? ` data-pi="${k}"` : ''}><span>${esc(x.label)}</span>${x.detail ? `<small>${esc(x.detail)}</small>` : ''}</div>`;
      })
      .join('');
  };
  const close = () => {
    box.hidden = true;
    active = null;
    input.oninput = input.onkeydown = box.onclick = null;
    ret?.focus?.({ preventScroll: true });
  };
  const pick = (i) => {
    const item = items.filter((x) => x.run)[i];
    close();
    item?.run();
  };
  active?.close();
  active = { close };
  box.querySelector('.pal-in span').textContent = prompt;
  input.value = '';
  box.hidden = false;
  input.oninput = () => ((index = 0), render());
  input.onkeydown = (e) => {
    if (e.key === 'Escape') close();
    else if (e.key === 'ArrowDown') (index++, render());
    else if (e.key === 'ArrowUp') ((index = Math.max(0, index - 1)), render());
    else if (e.key === 'Enter') {
      if (items.some((x) => x.run)) pick(index);
      else if (onEnter) {
        const q = input.value;
        close();
        onEnter(q);
      }
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };
  box.onclick = (e) => {
    const row = e.target.closest('[data-pi]');
    if (row) pick(+row.dataset.pi);
    else if (e.target === box) close();
  };
  render();
  input.focus();
}

export const pickerOpen = () => active !== null;
