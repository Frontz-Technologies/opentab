import { Button } from "@/components/ui/button";

/** The buttons of a document's action bar; `on` false leaves one out. */
export function actionButton(pending: boolean) {
  return function button(
    on: boolean,
    label: string,
    icon: React.ReactNode,
    go: () => void,
  ) {
    return (
      on && (
        <Button size="sm" variant="outline" disabled={pending} onClick={go}>
          {icon}
          {label}
        </Button>
      )
    );
  };
}
