import {createRoot} from 'react-dom/client';
import SpotlightCard from './react-bits/SpotlightCard.jsx';

export function mountSpotlight(element) {
  const root = createRoot(element);
  root.render(
    <SpotlightCard
      spotlightColor="#d7fa52"
      spotlightSize={360}
      intensity={0.22}
      borderGlow={0.45}
      proximity={40}
      flare={false}
      style={{
        width: '100%',
        height: '100%',
        padding: 0,
        borderRadius: 'inherit',
        '--spotlight-card-surface': 'transparent',
        '--spotlight-card-border': 'transparent',
        '--spotlight-card-shadow': 'none',
      }}
    />,
  );
  return () => root.unmount();
}
