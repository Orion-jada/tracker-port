/**
 * Guided mini-labs, modeled on the Ball Toss Tutorial: a question, a prediction, an
 * experiment, the governing equations, a measurement and an explanation. Each step can
 * set up the simulation; every number the student reads comes from the engine.
 */
import { DEG } from "./models/common";
import { viewFor } from "./models";
import { setPaths } from "./paths";
import { graph, type GraphSpec } from "./quantities";
import type { SimDocument } from "./simDoc.svelte";
import { simPrefs } from "./simPrefs.svelte";
import type { ModelType, SimulationConfig } from "./types";

export type LabStepKind = "question" | "predict" | "experiment" | "equations" | "measure" | "explain";

export interface LabAction {
  label: string;
  run(doc: SimDocument): void;
}

export interface LabStep {
  kind: LabStepKind;
  title: string;
  body: string;
  tasks?: string[];
  actions?: LabAction[];
}

export interface MiniLab {
  id: string;
  title: string;
  model: ModelType;
  summary: string;
  setup(): SimulationConfig;
  graphs: GraphSpec[];
  prediction: { prompt: string; options: string[]; answer: number; why: string };
  steps: LabStep[];
}

function config(type: ModelType, name: string, edits: [string, unknown][], seconds?: number): SimulationConfig {
  const base = viewFor(type).defaultConfig();
  const cfg = { ...base, name, model: setPaths(base.model, edits) };
  if (seconds && cfg.time.type === "uniform") cfg.time = { ...cfg.time, t_end_s: cfg.time.t0_s + seconds };
  return cfg;
}

function edit(label: string, edits: [string, unknown][]): LabAction {
  return {
    label,
    run(doc) {
      doc.apply({ ...doc.config, model: setPaths(doc.config.model, edits) }, label);
      doc.reset();
    },
  };
}

const play: LabAction = {
  label: "Play",
  run(doc) {
    doc.reset();
    doc.play();
  },
};

export const LABS: MiniLab[] = [
  {
    id: "heavy-ball",
    title: "Does a heavier ball fall faster?",
    model: "free_fall",
    summary: "Drop two balls of different mass, first in a vacuum and then through air.",
    setup: () => config("free_fall", "Heavy vs light ball", [["mass_kg", 0.2], ["y0_m", 5], ["vy0_m_s", 0], ["ground_y_m", 0], ["restitution", 0], ["linear_drag_kg_s", 0], ["quadratic_drag_kg_m", 0]], 1.4),
    graphs: [graph("y"), graph("vy")],
    prediction: {
      prompt: "A 0.2 kg ball and a 2 kg ball are dropped from 5 m with no air. Which lands first?",
      options: ["The heavier ball", "They land together", "The lighter ball"],
      answer: 1,
      why: "Without air, every object falls with the same acceleration g. Weight grows with mass, but so does inertia, and the two cancel.",
    },
    steps: [
      { kind: "question", title: "The question", body: "Aristotle taught that heavy things fall faster. Galileo argued they don't. Who was right, and does air change the answer?" },
      { kind: "predict", title: "Predict", body: "" },
      {
        kind: "experiment",
        title: "Run it",
        body: "Play the 0.2 kg drop and note when it lands (the diamond on the timeline). Then make the ball ten times heavier and play again.",
        actions: [edit("Light ball, 0.2 kg", [["mass_kg", 0.2]]), edit("Heavy ball, 2 kg", [["mass_kg", 2]]), play],
        tasks: ["Read the landing time from the timeline event or the y(t) graph."],
      },
      {
        kind: "equations",
        title: "The equations",
        body: "In free fall the only force is weight, F = mg, so a = F/m = g. The mass cancels, and y = y₀ − ½gt² is the same for both balls.",
        actions: [{ label: "Show equations", run: (d) => d.showReadout("equations") }],
      },
      {
        kind: "measure",
        title: "Now add air",
        body: "Turn on quadratic air drag and compare the two masses again. Watch vᵧ(t) level off at a terminal velocity.",
        actions: [
          edit("Air drag, light ball", [["quadratic_drag_kg_m", 0.02], ["mass_kg", 0.2]]),
          edit("Air drag, heavy ball", [["quadratic_drag_kg_m", 0.02], ["mass_kg", 2]]),
          play,
        ],
        tasks: ["Which ball reaches the higher terminal speed?", "Read the terminal velocity in Equations."],
      },
      {
        kind: "explain",
        title: "Why",
        body: "Without air, mass cancels and both land together. With air, drag depends on speed and size but not on mass, so the heavier ball's weight beats drag for longer: it reaches a higher terminal speed and lands first.",
      },
    ],
  },
  {
    id: "launch-angle",
    title: "Which launch angle goes farthest?",
    model: "projectile",
    summary: "Launch at the same speed and different angles, then measure the range.",
    setup: () => config("projectile", "Best launch angle", [["x0_m", 0], ["y0_m", 0], ["vx0_m_s", 8 * Math.cos(30 * DEG)], ["vy0_m_s", 8 * Math.sin(30 * DEG)], ["ground_y_m", 0], ["restitution", 0], ["quadratic_drag_kg_m", 0], ["linear_drag_kg_s", 0]], 1.8),
    graphs: [graph("y"), { id: "x:y", title: "Path y(x)", x: "x", y: ["y"] }],
    prediction: {
      prompt: "A ball is launched from the ground at 8 m/s. Which angle lands farthest away?",
      options: ["30°", "45°", "60°", "They all land at the same distance"],
      answer: 1,
      why: "Range is R = v²·sin(2θ)/g, largest when 2θ = 90°. Angles that add to 90° (30° and 60°) land at the same spot.",
    },
    steps: [
      { kind: "question", title: "The question", body: "Throw too flat and the ball lands quickly; throw too steep and it goes up instead of out. Somewhere in between is the farthest throw." },
      { kind: "predict", title: "Predict", body: "" },
      {
        kind: "experiment",
        title: "Run it",
        body: "Launch at each angle and compare where the ball lands. The strobe images show equal time steps.",
        actions: [
          edit("30°", [["vx0_m_s", 8 * Math.cos(30 * DEG)], ["vy0_m_s", 8 * Math.sin(30 * DEG)]]),
          edit("45°", [["vx0_m_s", 8 * Math.cos(45 * DEG)], ["vy0_m_s", 8 * Math.sin(45 * DEG)]]),
          edit("60°", [["vx0_m_s", 8 * Math.cos(60 * DEG)], ["vy0_m_s", 8 * Math.sin(60 * DEG)]]),
        ],
        tasks: ["Try any angle by dragging the green arrow's tip on the canvas.", "Use the Measure tool (D) to measure the range."],
      },
      {
        kind: "equations",
        title: "The equations",
        body: "Horizontal motion is uniform, x = v₀ cos θ · t; vertical motion is uniformly accelerated, y = v₀ sin θ · t − ½gt². The engine reports the range and the time of flight.",
        actions: [{ label: "Show equations", run: (d) => d.showReadout("equations") }],
      },
      {
        kind: "measure",
        title: "Measure",
        body: "Read the range from Equations for 30°, 45° and 60°. Then add air drag and look for the new best angle.",
        actions: [edit("Add air drag", [["quadratic_drag_kg_m", 0.01]]), edit("Remove air drag", [["quadratic_drag_kg_m", 0]])],
      },
      { kind: "explain", title: "Why", body: "Without air the best angle is 45°, and complementary angles tie. With drag the ball loses speed faster on long, high flights, so the best angle drops below 45°." },
    ],
  },
  {
    id: "block-slide",
    title: "When does the block start to slide?",
    model: "inclined_plane",
    summary: "Tilt a ramp until static friction lets go.",
    setup: () => config("inclined_plane", "When does it slide?", [["incline_angle_rad", 20 * DEG], ["vs0_m_s", 0], ["s0_m", 1.2], ["mu_static", 0.5], ["mu_kinetic", 0.3], ["mass_kg", 1]], 1.5),
    graphs: [graph("vs"), graph("s")],
    prediction: {
      prompt: "With μs = 0.5, does a heavier block need a steeper ramp before it slides?",
      options: ["Yes, heavier blocks need a steeper ramp", "No, the angle depends only on μs", "No, heavier blocks slide at a lower angle"],
      answer: 1,
      why: "Both the downhill pull (mg sin θ) and the maximum static friction (μs mg cos θ) are proportional to mass, so the block slips when tan θ > μs whatever its mass.",
    },
    steps: [
      { kind: "question", title: "The question", body: "A block rests on a ramp. Tilt the ramp slowly: at some angle it suddenly breaks loose. What decides that angle?" },
      { kind: "predict", title: "Predict", body: "" },
      {
        kind: "experiment",
        title: "Run it",
        body: "Drag the ramp's angle handle up a little at a time, or use the steps below. Play after each change.",
        actions: [edit("20°", [["incline_angle_rad", 20 * DEG]]), edit("25°", [["incline_angle_rad", 25 * DEG]]), edit("30°", [["incline_angle_rad", 30 * DEG]]), play],
        tasks: ["Find the smallest angle where the block slides.", "Repeat with a 5 kg block."],
      },
      {
        kind: "equations",
        title: "The equations",
        body: "The block slides when mg sin θ > μs·N with N = mg cos θ, that is when tan θ > μs. The engine reports the critical angle.",
        actions: [{ label: "Show equations", run: (d) => d.showReadout("equations") }, { label: "Show forces", run: () => ((simPrefs.showForce = true), (simPrefs.showFbd = true)) }],
      },
      {
        kind: "measure",
        title: "Measure",
        body: "Compare the angle you found with arctan(μs) for μs = 0.5. Then change μs and check that the critical angle follows.",
        actions: [edit("Heavier block, 5 kg", [["mass_kg", 5]]), edit("μs = 0.8", [["mu_static", 0.8]])],
      },
      { kind: "explain", title: "Why", body: "Mass scales both the pull down the ramp and the grip of friction, so it cancels: only μs sets the critical angle, θc = arctan μs ≈ 26.6° for μs = 0.5. Once sliding, the smaller kinetic coefficient takes over, which is why it accelerates away." },
    ],
  },
  {
    id: "spring-period",
    title: "What sets a spring's period?",
    model: "spring_mass",
    summary: "Change amplitude and mass and time the oscillation.",
    setup: () => config("spring_mass", "Spring period", [["x0_m", 0.65], ["vx0_m_s", 0], ["mass_kg", 0.5], ["stiffness_n_m", 20], ["damping_kg_s", 0]], 4),
    graphs: [graph("x"), graph(["K", "U", "E"], "t", "Energy")],
    prediction: {
      prompt: "Which change makes the cart take longer per oscillation?",
      options: ["Pulling it out twice as far", "Making it four times heavier", "Both", "Neither"],
      answer: 1,
      why: "For an ideal spring T = 2π√(m/k): it depends on mass and stiffness, not on amplitude.",
    },
    steps: [
      { kind: "question", title: "The question", body: "A cart on a spring bounces back and forth. A bigger pull gives a bigger swing, but does it change how long each swing takes?" },
      { kind: "predict", title: "Predict", body: "" },
      {
        kind: "experiment",
        title: "Run it",
        body: "Play, then double the amplitude by dragging the cart further from equilibrium. Then try a heavier cart.",
        actions: [edit("Amplitude 0.15 m", [["x0_m", 0.65]]), edit("Amplitude 0.30 m", [["x0_m", 0.8]]), edit("Mass ×4 (2 kg)", [["mass_kg", 2]]), play],
        tasks: ["Count peaks on x(t) in four seconds."],
      },
      { kind: "equations", title: "The equations", body: "Hooke's law F = −kx gives simple harmonic motion with ω = √(k/m) and T = 2π/ω.", actions: [{ label: "Show equations", run: (d) => d.showReadout("equations") }] },
      { kind: "measure", title: "Measure", body: "Hover the x(t) graph to read the time of two successive peaks. Compare with the period in Equations.", actions: [{ label: "Show energy bars", run: (d) => d.showReadout("energy") }] },
      { kind: "explain", title: "Why", body: "A bigger stretch means a bigger force, which exactly makes up for the longer distance. A heavier cart responds more slowly to the same force: four times the mass doubles the period." },
    ],
  },
  {
    id: "pendulum-amplitude",
    title: "Does a bigger swing take longer?",
    model: "pendulum",
    summary: "Compare small and large swings with the small-angle formula.",
    setup: () => config("pendulum", "Pendulum amplitude", [["theta0_rad", 10 * DEG], ["omega0_rad_s", 0], ["length_m", 1], ["damping_n_m_s", 0]], 6),
    graphs: [graph("theta"), graph(["K", "U", "E"], "t", "Energy")],
    prediction: {
      prompt: "Compared with a 10° swing, a 60° swing of the same pendulum takes…",
      options: ["Exactly the same time", "A little longer", "Much less time"],
      answer: 1,
      why: "T = 2π√(L/g) is exact only for small angles. At 60° the restoring force grows more slowly than the angle, and the period is about 7% longer.",
    },
    steps: [
      { kind: "question", title: "The question", body: "Galileo noticed a swinging lamp seemed to keep the same time whether it swung far or not. Is that exactly true?" },
      { kind: "predict", title: "Predict", body: "" },
      { kind: "experiment", title: "Run it", body: "Play the 10° swing, then drag the bob out to 60° and play again.", actions: [edit("θ₀ = 10°", [["theta0_rad", 10 * DEG]]), edit("θ₀ = 60°", [["theta0_rad", 60 * DEG]]), edit("θ₀ = 120°", [["theta0_rad", 120 * DEG]]), play] },
      { kind: "equations", title: "The equations", body: "The exact motion obeys θ″ = −(g/L) sin θ. Replacing sin θ by θ gives the small-angle period T₀ = 2π√(L/g).", actions: [{ label: "Show equations", run: (d) => d.showReadout("equations") }] },
      { kind: "measure", title: "Measure", body: "In Equations, compare the small-angle period with the exact period at each amplitude." },
      { kind: "explain", title: "Why", body: "For small swings the two periods agree within a fraction of a percent, which is why pendulum clocks work. At large angles sin θ < θ, the pull back is weaker than the linear model assumes, and each swing takes longer." },
    ],
  },
  {
    id: "collision-energy",
    title: "Where does the kinetic energy go?",
    model: "collision",
    summary: "Compare elastic and sticky collisions on a track.",
    setup: () => config("collision", "Elastic vs inelastic", [["restitution", 1], ["bodies.0.vx0_m_s", 1.5], ["bodies.1.vx0_m_s", 0], ["bodies.0.mass_kg", 0.5], ["bodies.1.mass_kg", 1]], 1.6),
    graphs: [graph(["sys_px"], "t", "Total momentum"), graph(["sys_K", "sys_U", "sys_Q", "sys_E"], "t", "System energy")],
    prediction: {
      prompt: "Two carts collide and stick together. What is conserved?",
      options: ["Momentum and kinetic energy", "Momentum only", "Kinetic energy only", "Neither"],
      answer: 1,
      why: "With no outside horizontal force, total momentum is always conserved. Kinetic energy is conserved only in perfectly elastic collisions.",
    },
    steps: [
      { kind: "question", title: "The question", body: "When carts bounce apart or stick together, the total motion seems to survive. Which quantities really stay the same?" },
      { kind: "predict", title: "Predict", body: "" },
      { kind: "experiment", title: "Run it", body: "Play the elastic collision, then make it perfectly inelastic (e = 0) and play again.", actions: [edit("Elastic, e = 1", [["restitution", 1]]), edit("Sticky, e = 0", [["restitution", 0]]), edit("Partly elastic, e = 0.5", [["restitution", 0.5]]), play] },
      { kind: "equations", title: "The equations", body: "m₁v₁ + m₂v₂ is the same before and after. The restitution e = −(v₂′ − v₁′)/(v₂ − v₁) sets how much kinetic energy remains.", actions: [{ label: "Show equations", run: (d) => d.showReadout("equations") }] },
      { kind: "measure", title: "Measure", body: "Watch the momentum graph stay flat through the collision while the kinetic energy drops when e < 1. The engine reports the energy lost.", actions: [{ label: "Show energy bars", run: (d) => d.showReadout("energy") }] },
      { kind: "explain", title: "Why", body: "The carts push on each other with equal and opposite forces for the same time, so their momentum changes cancel. Kinetic energy can turn into heat, sound and deformation, shown here as dissipated energy." },
    ],
  },
  {
    id: "circular-accel",
    title: "Which way does the acceleration point?",
    model: "uniform_circular_motion",
    summary: "An object moving at constant speed is still accelerating.",
    setup: () => config("uniform_circular_motion", "Circular acceleration", [["radius_m", 1], ["omega_rad_s", 2]], 3.2),
    graphs: [graph(["vx", "vy"], "t", "Velocity components"), graph(["ax", "ay"], "t", "Acceleration components")],
    prediction: {
      prompt: "A puck moves around a circle at constant speed. Its acceleration points…",
      options: ["Along its velocity", "Toward the center", "Away from the center", "Nowhere: the speed is constant, so a = 0"],
      answer: 1,
      why: "The velocity keeps changing direction. That change points toward the center, so the acceleration is centripetal with magnitude v²/R.",
    },
    steps: [
      { kind: "question", title: "The question", body: "The speed never changes. Is the puck accelerating at all?" },
      { kind: "predict", title: "Predict", body: "" },
      { kind: "experiment", title: "Run it", body: "Show the velocity and acceleration arrows and play. Then double the speed.", actions: [{ label: "Show v and a arrows", run: () => ((simPrefs.showVelocity = true), (simPrefs.showAcceleration = true)) }, edit("ω = 2 rad/s", [["omega_rad_s", 2]]), edit("ω = 4 rad/s", [["omega_rad_s", 4]]), play] },
      { kind: "equations", title: "The equations", body: "v = ωR and a꜀ = v²/R = ω²R, directed to the center. The string must supply F꜀ = m·a꜀.", actions: [{ label: "Show equations", run: (d) => d.showReadout("equations") }] },
      { kind: "measure", title: "Measure", body: "Read a꜀ in Equations at ω = 2 and ω = 4 rad/s. How does it scale?" },
      { kind: "explain", title: "Why", body: "Acceleration is any change in velocity, including direction. Doubling ω doubles the speed and the rate of turning, so the centripetal acceleration grows four times." },
    ],
  },
];

export function labById(id: string): MiniLab | undefined {
  return LABS.find((l) => l.id === id);
}
