import { foilProfileLabel, textProfileLabel } from '../lib/printPaper';

function ProfileSelect({ label, profileLabel, standardLabel = 'Standard', available, value, disabled, onChange }) {
  return <label className="print-list-name">{label}
    <select value={value ?? ''} disabled={disabled} onChange={event => onChange(event.target.value || undefined)}>
      <option value="">{standardLabel}</option>
      {value && !available.includes(value) && <option value={value} disabled>{profileLabel(value)}</option>}
      {available.map(profile => <option key={profile} value={profile}>{profileLabel(profile)}</option>)}
    </select>
  </label>;
}

export default function PrintFoilProfileSelect(props) {
  return <ProfileSelect label="Artwork color" profileLabel={foilProfileLabel} {...props} />;
}

export function PrintTextProfileSelect(props) {
  return <ProfileSelect label="Small white text" profileLabel={props.standardLabel ? value => `${textProfileLabel(value)} on every card` : textProfileLabel} {...props} />;
}
