import logoDark from '../assets/fluxrig-logo-dark.svg';
import logoLight from '../assets/fluxrig-logo.svg';
import { useTheme } from '../theme/ThemeProvider';

// The logo, in the variant that reads on the theme in use. It is an image file:
// the policy of the page allows no inline style, which an inline SVG would carry.
export function Logo({ className }: { className?: string }) {
  const { theme } = useTheme();
  return <img src={theme === 'dark' ? logoDark : logoLight} alt="fluxrig" className={className} />;
}
