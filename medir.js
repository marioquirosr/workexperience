// Vercel Web Analytics, sin contar las visitas de Mario.
// ?soyyo=1 marca este navegador para no contarlo; ?soyyo=0 quita la marca.
(function () {
  var CLAVE = 'mq-no-contar';
  var params = new URLSearchParams(location.search);
  var orden = params.get('soyyo');
  var marcado = false;
  var guardado = true;

  try {
    if (orden === '1') localStorage.setItem(CLAVE, '1');
    if (orden === '0') localStorage.removeItem(CLAVE);
    marcado = localStorage.getItem(CLAVE) === '1';
  } catch (e) {
    guardado = false;
  }

  if (orden === '1' || orden === '0') {
    params.delete('soyyo');
    var resto = params.toString();
    history.replaceState(history.state, '', location.pathname + (resto ? '?' + resto : '') + location.hash);
    aviso(!guardado ? 'Este navegador no deja guardar la marca'
      : marcado ? 'Listo: tus visitas ya no cuentan'
      : 'Tus visitas vuelven a contar');
  }

  if (marcado || orden === '1') return;

  window.va = window.va || function () { (window.vaq = window.vaq || []).push(arguments); };
  var s = document.createElement('script');
  s.defer = true;
  s.src = '/_vercel/insights/script.js';
  document.head.appendChild(s);

  function aviso(texto) {
    function mostrar() {
      var d = document.createElement('div');
      d.setAttribute('role', 'status');
      d.textContent = texto;
      d.style.cssText = 'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:99999;' +
        'background:#16151A;color:#fff;padding:14px 20px;border-radius:12px;border:1px solid #fff;' +
        'font:600 16px/1.3 "DM Sans",system-ui,sans-serif;text-align:center;width:max-content;max-width:calc(100vw - 32px);box-sizing:border-box';
      document.body.appendChild(d);
      setTimeout(function () { d.remove(); }, 5000);
    }
    if (document.body) mostrar(); else document.addEventListener('DOMContentLoaded', mostrar);
  }
})();
