import { authenticated, type Sender } from "../gen/_machine.ts";
import type { Actor } from "../gen/index.effect.ts";

export function authenticateMonitor(): Sender<"Monitor"> {
  return authenticated("Monitor");
}

export function authenticateWalletOwner(): Sender<"WalletOwner"> {
  return authenticated("WalletOwner");
}

export function authenticateSystem(): Sender<"System"> {
  return authenticated("System");
}

export function authenticateActor<A extends Actor>(actor: A): Sender<A> {
  return authenticated(actor);
}
