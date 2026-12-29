import React from "react";

// One button in the bottom bar. A short label can have a longer accessible name.
export function PhoneTab({ active, icon: Icon, label, title = label, ...button }) {
  return (
    <button type="button" className={`phoneTab ${active ? "active" : ""}`} title={title} aria-label={title} {...button}>
      <Icon size={16} />
      <span>{label}</span>
    </button>
  );
}
