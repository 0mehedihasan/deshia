import { FolderOpen } from 'lucide-react';
import { Button } from '@/components/ui/button';

export function PathField(props: {
  label: string;
  value: string;
  placeholder: string;
  nativeBrowse: boolean;
  onChange: (v: string) => void;
  onBrowse: () => void;
}) {
  return (
    <label className="block">
      <span className="metric-label mb-1.5 block">{props.label}</span>
      <div className="flex gap-2">
        <input
          value={props.value}
          onChange={(e) => props.onChange(e.target.value)}
          placeholder={props.placeholder}
          spellCheck={false}
          className="h-9 flex-1 rounded border border-border-strong bg-bg px-3 font-mono text-meta-lg text-text placeholder:text-muted focus:border-primary focus:outline-none"
        />
        <Button
          variant="secondary"
          size="md"
          onClick={props.onBrowse}
          disabled={!props.nativeBrowse}
          title={
            props.nativeBrowse
              ? 'Browse for a folder'
              : 'The native folder picker is only available in the DeshiA desktop app. In a browser, type or paste an absolute path.'
          }
        >
          <FolderOpen size={15} />
          Browse
        </Button>
      </div>
    </label>
  );
}
