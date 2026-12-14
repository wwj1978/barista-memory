/**
 * Value template for a numeric MQTT sensor whose JSON field may be null.
 *
 * Home Assistant refuses a numeric sensor (unit, device class or state class
 * set) whose state is the text 'unknown' and keeps the previous value, so a
 * null must render as `None`, which the MQTT sensor reads as an unknown state.
 * `guard` is an extra condition that must hold before the field is read
 * (the parent object exists).
 */
export function nullableNumber(path: string, guard?: string): string {
  const cond = guard ? `${guard} and ${path} is not none` : `${path} is not none`;
  return `{{ ${path} if ${cond} else none }}`;
}
