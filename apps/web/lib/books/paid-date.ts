/** Whether a bill can be paid on this day: never one that has not come. */
export const canBePaidOn = (date: string, today: string) =>
  !!date && date <= today;
