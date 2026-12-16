const el = selector => document.querySelector(selector);
const input = el('#reason');
const notice = el('#notice');
const submit = el('form button');
const clock = () => { el('#clock').textContent = new Date().toLocaleTimeString('ru-RU'); };
clock();
setInterval(clock, 1000);

function count() {
  const length = [...input.value].length;
  el('#meter').textContent = length + ' / 140';
  el('#meter').classList.toggle('invalid', length > 140);
  input.setCustomValidity(length > 140 ? 'Сократи ответ до 140 символов.' : '');
}
input.addEventListener('input', count);

let request = 0;
async function refresh() {
  const current = ++request;
  el('#reload').disabled = true;
  el('#error').textContent = '';
  try {
    const response = await fetch('/api', {cache:'no-store'});
    if (!response.ok) throw Error();
    const rows = await response.json();
    if (current !== request) return;
    el('ol').replaceChildren(...rows.map(({id,reason}) => {
      const row = document.createElement('li');
      row.dataset.id = '№ ' + id;
      row.textContent = reason;
      return row;
    }));
    el('ol').scrollTop = 0;
    el('#empty').hidden = rows.length > 0;
  } catch {
    if (current === request) {
      el('#empty').hidden = true;
      el('#error').textContent = 'Список не загрузился. Нажми ↻, чтобы повторить.';
    }
  } finally {
    if (current === request) el('#reload').disabled = false;
  }
}
el('#reload').addEventListener('click', refresh);
el('form').addEventListener('submit', async event => {
  event.preventDefault();
  const reason = input.value.trim();
  if (!reason) {
    notice.textContent = 'Введи текст ответа.';
    input.focus();
    return;
  }
  submit.disabled = true;
  input.readOnly = true;
  notice.textContent = 'Сохраняем…';
  try {
    const response = await fetch('/api', {
      method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({reason})
    });
    if (!response.ok) throw Error();
    const row = await response.json();
    input.value = '';
    count();
    notice.textContent = 'Ответ № ' + row.id + ' сохранён.';
    await refresh();
  } catch {
    notice.textContent = 'Не удалось подтвердить сохранение. Проверь список перед повтором.';
  } finally {
    input.readOnly = false;
    submit.disabled = false;
  }
});
refresh();
