import { useTheme, type ThemeChoice } from './ThemeProvider';

const CHOICES: Array<{ value: ThemeChoice; label: string; hint: string }> = [
  { value: 'light', label: 'Light', hint: 'Light colours, whatever the system uses' },
  { value: 'dark', label: 'Dark', hint: 'Dark colours, whatever the system uses' },
  { value: 'system', label: 'System', hint: 'The colours the system of this computer uses' },
];

export function ThemeToggle() {
  const { choice, setChoice } = useTheme();
  return (
    <div className="join" role="group" aria-label="Theme">
      {CHOICES.map((c) => (
        <button
          key={c.value}
          type="button"
          aria-pressed={choice === c.value}
          title={c.hint}
          className={`btn btn-xs join-item ${choice === c.value ? 'btn-active' : ''}`}
          onClick={() => setChoice(c.value)}
        >
          {c.label}
        </button>
      ))}
    </div>
  );
}
