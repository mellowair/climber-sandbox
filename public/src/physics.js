import { add, clamp, scale, subtract } from './math.js';
import { TUNING, WORLD } from './rig-config.js';

export class PhysicsSystem {
  velocity = { x: 0, y: 0 };
  settle = null;

  get momentum() { return scale(this.velocity, TUNING.mass); }

  stop() {
    this.velocity = { x: 0, y: 0 };
    this.settle = null;
  }

  beginSettle(position, attached, nudge = 0) {
    const averageX = attached.reduce((sum, contact) => sum + contact.position.x, 0) / attached.length;
    this.settle = { seconds: TUNING.settleSeconds, averageX, startY: position.y };
    this.velocity = { x: nudge, y: 7 };
  }

  stepAttached(pose, dt, restrict) {
    if (!this.settle) return pose;
    const settle = this.settle;
    const accelerationX = (settle.averageX - pose.position.x) * 3.7;
    this.velocity = scale(add(this.velocity, scale({ x: accelerationX, y: TUNING.settleGravity }, dt)), Math.exp(-TUNING.settleDrag * dt));
    const requested = { ...pose, position: add(pose.position, scale(this.velocity, dt)) };
    const result = restrict(pose, requested);
    this.velocity = scale(subtract(result.pose.position, pose.position), 1 / dt);
    settle.seconds -= dt;
    if (settle.seconds <= 0 || result.pose.position.y > settle.startY + 9) this.stop();
    return result.pose;
  }

  stepFall(pose, dt, floorY) {
    this.velocity = add(this.velocity, { x: 0, y: TUNING.gravity * dt });
    const next = add(pose.position, scale(this.velocity, dt));
    const position = { x: clamp(next.x, 24, WORLD.width - 24), y: Math.min(next.y, floorY) };
    const rotation = pose.rotation * Math.exp(-4 * dt);
    return { pose: { position, rotation }, landed: next.y >= floorY };
  }

  stability(center, bound) {
    if (bound.length === 0) return 0;
    const xs = bound.map((contact) => contact.position.x);
    const distance = Math.max(0, Math.min(...xs) - center.x, center.x - Math.max(...xs));
    return clamp((bound.length / 4) * (1 - distance / 48), 0, 1);
  }
}
