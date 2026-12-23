// The page a merchant sees while the bank decides. Looks again every 5 seconds for two minutes, and changes when there is an answer.
let left = 24;
async function look() {
  const html = await fetch(location.href, { cache: 'no-store' }).then(res => res.text()).catch(() => '');
  const now = document.querySelector('main'), next = new DOMParser().parseFromString(html, 'text/html');
  const found = next.querySelector('main');
  if (found && found.dataset.status !== now.dataset.status) {
    now.dataset.status = found.dataset.status;
    now.replaceChildren(...found.childNodes);
    document.title = next.title;
  } else if (--left) {
    setTimeout(look, 5000);
  }
}
setTimeout(look, 5000);
