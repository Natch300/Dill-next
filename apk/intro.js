const seenKey = 'dill-next-apk-intro-complete';
const preview = new URLSearchParams(location.search).get('intro') === '1';
const deck = document.querySelector('[data-intro-deck]');
const slides = [...deck.querySelectorAll('[data-intro-slide]')];
const pages = [...document.querySelectorAll('[data-intro-page]')];
const skip = document.querySelector('.intro-skip');
const back = document.querySelector('[data-intro-back]');
const next = document.querySelector('[data-intro-next]');
const finish = document.querySelector('[data-intro-finish]');
const status = document.querySelector('[data-intro-status]');

function introSeen() {
  try {
    return localStorage.getItem(seenKey) === 'true';
  } catch {
    return false;
  }
}

function enterWorkspace() {
  try {
    localStorage.setItem(seenKey, 'true');
  } catch {
    // Enter the workspace even when this page cannot persist the preference.
  }
  location.replace(finish.href);
}

if (!preview && introSeen()) {
  location.replace(finish.href);
} else {
  let current = 0;
  let swipe;

  function showSlide(index) {
    if (index < 0 || index >= slides.length || index === current) return;

    const focused = document.activeElement;
    const previous = slides[current];
    slides[index].dataset.enter = index > current ? 'next' : 'back';
    previous.hidden = true;
    previous.removeAttribute('data-enter');
    slides[index].hidden = false;
    current = index;

    for (const [i, page] of pages.entries()) {
      if (i === current) page.setAttribute('aria-current', 'step');
      else page.removeAttribute('aria-current');
    }
    const last = current === slides.length - 1;
    back.hidden = current === 0;
    next.hidden = last;
    finish.hidden = !last;
    if (focused === next && last) finish.focus({ preventScroll: true });
    if ((focused === back && back.hidden) || (focused === finish && !last)) {
      next.focus({ preventScroll: true });
    }
    const title = slides[current].querySelector('h1').textContent;
    status.textContent = `${current + 1} of ${slides.length}. ${title}`;
    if (window.scrollY > 0) window.scrollTo({ top: 0, behavior: 'instant' });
  }

  skip.hidden = false;
  document.querySelector('[data-intro-pages]').hidden = false;
  next.hidden = false;
  finish.hidden = true;
  back.addEventListener('click', () => showSlide(current - 1));
  next.addEventListener('click', () => showSlide(current + 1));
  for (const [i, page] of pages.entries()) {
    page.addEventListener('click', () => showSlide(i));
  }
  for (const exit of document.querySelectorAll('[data-intro-exit]')) {
    exit.addEventListener('click', event => {
      event.preventDefault();
      enterWorkspace();
    });
  }

  document.addEventListener('keydown', event => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      showSlide(current + (event.key === 'ArrowRight' ? 1 : -1));
    }
  });

  deck.addEventListener('pointerdown', event => {
    if (event.pointerType !== 'touch' || !event.isPrimary) return;
    // Reserve screen edges for the system Back gesture.
    if (event.clientX < 24 || event.clientX > innerWidth - 24) return;
    swipe = { id: event.pointerId, x: event.clientX, y: event.clientY };
  });
  deck.addEventListener('pointerup', event => {
    if (swipe?.id !== event.pointerId) return;
    const dx = event.clientX - swipe.x;
    const dy = event.clientY - swipe.y;
    swipe = undefined;
    if (Math.abs(dx) >= 48 && Math.abs(dx) >= Math.abs(dy) * 1.5) {
      showSlide(current + (dx < 0 ? 1 : -1));
    }
  });
  deck.addEventListener('pointercancel', () => { swipe = undefined; });
}
