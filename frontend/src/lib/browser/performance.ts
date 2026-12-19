export type Profile = "standard" | "light";
export type Preference = Profile | "auto";
const key = "tracker-port:preview";
const resultKey = key + ":recommended";

export function preference(): Preference {
  try {
    const value = localStorage.getItem(key);
    if (value === "standard" || value === "light") return value;
  } catch { /* Storage can be disabled on managed devices. */ }
  return "auto";
}

export function recommended(): Profile {
  try {
    if (localStorage.getItem(resultKey) === "light") return "light";
  } catch { /* Use the regular preview until tested. */ }
  return "standard";
}

export function saveProfile(value: Preference, measured = false) {
  try {
    localStorage.setItem(measured ? resultKey : key, value);
    return true;
  } catch { return false; }
}

export function useLightPreview() {
  const selected = preference();
  return (selected === "auto" ? recommended() : selected) === "light";
}
