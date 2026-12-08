import type { HoldType } from './model.ts';

// Dynamic tuning in metres, seconds, kilograms and newtons.
export const DYNAMIC = {
  gravity: 9.81, substeps: 4, launchSpeed: 5.8, maxSpeed: 12, reachHand: 5.1, reachFoot: 4,
  minDuration: .26, maxDuration: .52, steeringAngle: .57, captureGap: .065, captureFloor: .34,
  trainedCapture: { coordination: .022 }, trainedLaunchHeadroom: .24, launchChargeCapFloor: .82,
  outwardSpeed: .14, legPushCharge: .78, footPeelCharge: .44, preloadGravity: .28, driveGravity: .48,
  swingDrag: 1.35, supportBrake: 2.8, airborneDrag: .18, recoverSpeed: .21, fallSpeed: .47,
  maxArc: .48, idleCarry: .29, brakeTime: .17, overloadTime: .13, landingTime: .26, fallStallSeconds: .48,
  referenceMass: 70, captureSampleStep: .023, maxCaptureSamples: 5, airLimbSpeed: 1.45, airAimRange: .18, swingLegCarry: .14,
};

export const DYNO = {
  swingDamping: 1, swingVisualGain: 1, settleSpeed: .24, settleTurn: .44, hangStep: .12,
  hangExtensionTarget: .90, hangExtensionWeight: .14, supportedSettleSeconds: .92,
  matchWindowScale: 1, matchWindow: .60, matchSearch: .19, matchForecast: .74, matchGrace: .10, matchLandingAllowance: .40,
  matchReach: 4.5, matchGap: .055, matchCheck: 1 / 24, matchExecution: .46,
};

export const IMPACT_TOLERANCE: Record<HoldType, number> = {
  Jug: 1.20, Crimp: .43, Sloper: .62, Pinch: .78, Pocket: .72, Edge: .67,
  Foothold: .78, Macro: .94, Volume: .66,
};
