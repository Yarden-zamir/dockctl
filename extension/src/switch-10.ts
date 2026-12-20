import { switchCommand } from "./switch-slot";

export default async function Command() {
  await switchCommand(10);
}
