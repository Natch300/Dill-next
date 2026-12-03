const motion = matchMedia('(prefers-reduced-motion: no-preference)');
const desktop = matchMedia('(hover: hover) and (pointer: fine)');
const contrast = matchMedia('(prefers-contrast: more)');
let active = null;

function stylesheet(file) {
  if (document.querySelector(`link[href="${file}"]`)) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = file;
  document.head.append(link);
}

function revealWithGSAP(session) {
  const revision = session.revision;
  import('../vendor/gsap.js').then(({default:gsap}) => {
    if (active !== session || session.revision !== revision) return;
    const context = gsap.context(() => {
      if (!session.intro || scrollY > 60) return;
      const hero = session.root.querySelectorAll('[data-motion="hero"]');
      const photo = session.root.querySelector('.hero-photo');
      const intro = gsap.timeline();
      if (photo) intro.fromTo(photo, {scale:1.045}, {
        scale:1, duration:.86, ease:'power2.out', clearProps:'transform',
      }, 0);
      intro.fromTo(hero, {y:18, opacity:.5}, {
        y:0, opacity:1, duration:.58, stagger:.065, ease:'power3.out',
        clearProps:'transform,opacity',
      }, 0);
    }, session.root);
    const Observer = window.IntersectionObserver;
    const observer = Observer && new Observer(entries => {
      if (active !== session || session.revision !== revision) return;
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        observer.unobserve(entry.target);
        if (entry.target.contains(document.activeElement)) continue;
        context.add(() => gsap.fromTo(entry.target, {y:14, opacity:.65}, {
          y:0, opacity:1, duration:.46, ease:'power2.out',
          clearProps:'transform,opacity',
        }));
      }
    }, {threshold:.14});
    if (observer) session.root.querySelectorAll('[data-motion="reveal"]').forEach(element => observer.observe(element));
    session.cleanups.push(() => { observer?.disconnect(); context.revert(); });
  }).catch(() => { /* The landing remains readable without animation. */ });
}

function initLenis(session) {
  const revision = session.revision;
  import('../vendor/lenis.js').then(({default:Lenis}) => {
    if (active !== session || session.revision !== revision) return;
    stylesheet('vendor/lenis.css');
    session.lenis = new Lenis({
      autoRaf: true,
      lerp: .14,
      syncTouch: false,
      allowNestedScroll: true,
      stopInertiaOnNavigate: true,
      prevent: node => node.matches?.('dialog, #play-menu'),
    });
    session.cleanups.push(() => session.lenis.destroy());
  }).catch(() => { /* Native scrolling works if Lenis cannot load. */ });
}

function initSpotlight(session) {
  const revision = session.revision;
  const mount = session.root.querySelector('[data-spotlight-mount]');
  if (!mount || !window.IntersectionObserver) return;
  const observer = new IntersectionObserver(entries => {
    if (active !== session || session.revision !== revision || !entries.some(entry => entry.isIntersecting)) return;
    observer.disconnect();
    import('../vendor/spotlight.js').then(({mountSpotlight}) => {
      if (active !== session || session.revision !== revision || !mount.isConnected) return;
      stylesheet('vendor/spotlight.css');
      session.cleanups.push(mountSpotlight(mount));
    }).catch(() => { /* The product preview is rendered independently. */ });
  }, {rootMargin:'160px 0px'});
  observer.observe(mount);
  session.cleanups.push(() => observer.disconnect());
}

function sync(session) {
  session.revision++;
  for (const cleanup of session.cleanups.splice(0)) cleanup();
  session.lenis = null;
  if (document.hidden || !motion.matches) return;
  revealWithGSAP(session);
  if (desktop.matches) {
    initLenis(session);
    if (!contrast.matches) initSpotlight(session);
  }
}

export function startLandingMotion(root, {intro = false} = {}) {
  if (active?.root === root) return;
  stopLandingMotion();
  const session = {root, intro, cleanups:[], lenis:null, revision:0};
  active = session;
  const update = () => { session.intro = false; sync(session); };
  const queries = [motion, desktop, contrast];
  queries.forEach(query => query.addEventListener('change', update));
  document.addEventListener('visibilitychange', update);
  session.release = () => {
    queries.forEach(query => query.removeEventListener('change', update));
    document.removeEventListener('visibilitychange', update);
  };
  sync(session);
}

export function stopLandingMotion() {
  if (!active) return;
  const session = active;
  active = null;
  session.release();
  for (const cleanup of session.cleanups) cleanup();
}

export function smoothLandingScroll(section) {
  if (!active?.lenis || !motion.matches) return false;
  active.lenis.scrollTo(section, {duration:.58});
  return true;
}
