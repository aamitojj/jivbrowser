// Fixture only: a real react-select 5 control (bundled with esbuild by scripts/build_widget_fixtures.js).
import React from 'react';
import { createRoot } from 'react-dom/client';
import Select from 'react-select';

const options = ['Afghanistan', 'Bangladesh', 'Canada', 'India', 'Indonesia', 'Iran', 'Nepal', 'Pakistan', 'United Kingdom', 'United States']
  .map((c) => ({ value: c.slice(0, 3).toUpperCase(), label: c }));

function App() {
  const [v, setV] = React.useState(null);
  window.__rsValue = v ? v.value : '';
  return (
    <div className="field">
      <label id="nat-label" htmlFor="nationality-input">Nationality</label>
      <Select inputId="nationality-input" instanceId="nat" aria-labelledby="nat-label" options={options} value={v} onChange={setV} classNamePrefix="rs" placeholder="Select…" />
    </div>
  );
}
createRoot(document.getElementById('rs-root')).render(<App />);
