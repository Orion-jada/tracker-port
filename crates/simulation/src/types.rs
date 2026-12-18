use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use tracker_engine::Point;

pub const STANDARD_GRAVITY_M_S2: f64 = 9.80665;
pub const GRAVITATIONAL_CONSTANT: f64 = 6.67430e-11;
pub const COULOMB_CONSTANT: f64 = 8.9875517923e9;
pub const DEFAULT_MAX_STEPS: u32 = 2_000_000;
pub const MAX_SAMPLE_COUNT: usize = 500_000;
pub const DEFAULT_RTOL: f64 = 1e-8;
pub const DEFAULT_ATOL: f64 = 1e-10;
pub const DEFAULT_MAX_FIELD_V_M: f64 = 1e12;

fn default_g_const() -> f64 {
    GRAVITATIONAL_CONSTANT
}

fn default_coulomb_const() -> f64 {
    COULOMB_CONSTANT
}

fn default_max_field() -> f64 {
    DEFAULT_MAX_FIELD_V_M
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Vec3 {
    pub x: f64,
    pub y: f64,
    pub z: f64,
}

impl Vec3 {
    pub const ZERO: Self = Self {
        x: 0.0,
        y: 0.0,
        z: 0.0,
    };

    pub fn new(x: f64, y: f64, z: f64) -> Self {
        Self { x, y, z }
    }

    pub fn is_finite(self) -> bool {
        self.x.is_finite() && self.y.is_finite() && self.z.is_finite()
    }

    pub fn scale(self, k: f64) -> Self {
        Self::new(self.x * k, self.y * k, self.z * k)
    }

    pub fn dot(self, o: Self) -> f64 {
        self.x * o.x + self.y * o.y + self.z * o.z
    }

    pub fn cross(self, o: Self) -> Self {
        Self::new(
            self.y * o.z - self.z * o.y,
            self.z * o.x - self.x * o.z,
            self.x * o.y - self.y * o.x,
        )
    }

    pub fn norm_sq(self) -> f64 {
        self.dot(self)
    }

    pub fn norm(self) -> f64 {
        self.norm_sq().sqrt()
    }
}

impl std::ops::Add for Vec3 {
    type Output = Self;
    fn add(self, o: Self) -> Self {
        Self::new(self.x + o.x, self.y + o.y, self.z + o.z)
    }
}

impl std::ops::Sub for Vec3 {
    type Output = Self;
    fn sub(self, o: Self) -> Self {
        Self::new(self.x - o.x, self.y - o.y, self.z - o.z)
    }
}

pub(crate) fn pt(x: f64, y: f64) -> Point {
    Point {
        x: if x == 0.0 { 0.0 } else { x },
        y: if y == 0.0 { 0.0 } else { y },
    }
}

pub(crate) fn pt_finite(p: Point) -> bool {
    p.x.is_finite() && p.y.is_finite()
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SolverMethod {
    #[default]
    Auto,
    Analytical,
    Rk4,
    VelocityVerlet,
    SymplecticEuler,
    AdaptiveRk45,
    Boris,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SolverConfig {
    #[serde(default)]
    pub method: SolverMethod,
    #[serde(default)]
    pub physics_dt_s: Option<f64>,
    #[serde(default)]
    pub max_steps: Option<u32>,
    #[serde(default)]
    pub rtol: Option<f64>,
    #[serde(default)]
    pub atol: Option<f64>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum TimeSpec {
    Uniform {
        t0_s: f64,
        t_end_s: f64,
        sample_dt_s: f64,
    },
    Explicit {
        t0_s: f64,
        times_s: Vec<f64>,
    },
}

impl TimeSpec {
    pub fn t0_s(&self) -> f64 {
        match self {
            Self::Uniform { t0_s, .. } | Self::Explicit { t0_s, .. } => *t0_s,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DragMedium {
    pub air_density_kg_m3: f64,
    pub drag_coefficient: f64,
    pub cross_section_area_m2: f64,
}

impl DragMedium {
    pub fn quadratic_coeff(self) -> f64 {
        0.5 * self.air_density_kg_m3 * self.drag_coefficient * self.cross_section_area_m2
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum SpringAxis {
    #[serde(rename = "horizontal_1d", alias = "horizontal1d")]
    Horizontal1d,
    #[serde(rename = "vertical_1d", alias = "vertical1d")]
    Vertical1d,
    #[serde(rename = "planar_2d", alias = "planar2d")]
    Planar2d,
    AxisAngle {
        angle_rad: f64,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CollisionDimensions {
    OneD,
    TwoD,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CollisionBody {
    pub id: String,
    pub name: String,
    pub mass_kg: f64,
    pub radius_m: f64,
    pub x0_m: f64,
    pub y0_m: f64,
    pub vx0_m_s: f64,
    pub vy0_m_s: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CollisionBounds {
    #[serde(default)]
    pub min_x_m: Option<f64>,
    #[serde(default)]
    pub max_x_m: Option<f64>,
    #[serde(default)]
    pub min_y_m: Option<f64>,
    #[serde(default)]
    pub max_y_m: Option<f64>,
    pub wall_restitution: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct GravityBody {
    pub id: String,
    pub name: String,
    pub mass_kg: f64,
    pub x0_m: f64,
    pub y0_m: f64,
    pub vx0_m_s: f64,
    pub vy0_m_s: f64,
    #[serde(default)]
    pub fixed: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum ForceFieldElement {
    Uniform {
        fx_n: f64,
        fy_n: f64,
    },
    Gravity {
        g_m_s2: f64,
    },
    InverseSquare {
        center_x_m: f64,
        center_y_m: f64,
        strength_n_m2: f64,
        #[serde(default)]
        softening_m: f64,
    },
    Harmonic {
        center_x_m: f64,
        center_y_m: f64,
        stiffness_n_m: f64,
        #[serde(default)]
        rest_length_m: f64,
    },
    Drag {
        linear_kg_s: f64,
        quadratic_kg_m: f64,
    },
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CustomExpressionMode {
    #[default]
    Acceleration,
    Force,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ChargeBody {
    pub id: String,
    pub name: String,
    pub mass_kg: f64,
    pub charge_c: f64,
    pub x0_m: f64,
    pub y0_m: f64,
    pub vx0_m_s: f64,
    pub vy0_m_s: f64,
    #[serde(default)]
    pub fixed: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FixedPointCharge {
    pub x_m: f64,
    pub y_m: f64,
    pub charge_c: f64,
    #[serde(default)]
    pub softening_m: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CircuitTopology {
    Rc,
    Rl,
    Lc,
    Rlc,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ModelType {
    ConstantAcceleration,
    Projectile,
    FreeFall,
    InclinedPlane,
    SpringMass,
    Pendulum,
    Collision,
    UniformCircularMotion,
    CoupledSprings,
    DrivenOscillator,
    RotationalDynamics,
    RollingWithoutSlipping,
    OrbitalNbody,
    ForceField,
    CustomOde,
    CoulombNbody,
    ChargedParticleEm,
    Circuit,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum PhysicsModel {
    // Phase 1 — Core mechanics
    ConstantAcceleration {
        mass_kg: f64,
        x0_m: f64,
        y0_m: f64,
        vx0_m_s: f64,
        vy0_m_s: f64,
        ax_m_s2: f64,
        ay_m_s2: f64,
    },
    Projectile {
        mass_kg: f64,
        x0_m: f64,
        y0_m: f64,
        vx0_m_s: f64,
        vy0_m_s: f64,
        gravity_m_s2: f64,
        #[serde(default)]
        linear_drag_kg_s: f64,
        #[serde(default)]
        quadratic_drag_kg_m: f64,
        #[serde(default)]
        drag_medium: Option<DragMedium>,
        #[serde(default)]
        wind_vx_m_s: f64,
        #[serde(default)]
        wind_vy_m_s: f64,
        #[serde(default)]
        ground_y_m: Option<f64>,
        #[serde(default)]
        restitution: f64,
    },
    FreeFall {
        mass_kg: f64,
        #[serde(default)]
        x0_m: f64,
        y0_m: f64,
        vy0_m_s: f64,
        gravity_m_s2: f64,
        #[serde(default)]
        linear_drag_kg_s: f64,
        #[serde(default)]
        quadratic_drag_kg_m: f64,
        #[serde(default)]
        drag_medium: Option<DragMedium>,
        #[serde(default)]
        ground_y_m: Option<f64>,
        #[serde(default)]
        restitution: f64,
    },
    InclinedPlane {
        mass_kg: f64,
        incline_angle_rad: f64,
        #[serde(default)]
        origin_x_m: f64,
        #[serde(default)]
        origin_y_m: f64,
        s0_m: f64,
        vs0_m_s: f64,
        gravity_m_s2: f64,
        mu_static: f64,
        mu_kinetic: f64,
        #[serde(default)]
        applied_force_n: f64,
        #[serde(default)]
        min_s_m: Option<f64>,
        #[serde(default)]
        max_s_m: Option<f64>,
    },
    SpringMass {
        mass_kg: f64,
        stiffness_n_m: f64,
        #[serde(default)]
        damping_kg_s: f64,
        #[serde(default)]
        rest_length_m: f64,
        #[serde(default)]
        anchor_x_m: f64,
        #[serde(default)]
        anchor_y_m: f64,
        axis: SpringAxis,
        x0_m: f64,
        y0_m: f64,
        vx0_m_s: f64,
        vy0_m_s: f64,
        #[serde(default)]
        gravity_m_s2: f64,
    },
    Pendulum {
        mass_kg: f64,
        length_m: f64,
        gravity_m_s2: f64,
        #[serde(default)]
        damping_n_m_s: f64,
        #[serde(default)]
        pivot_x_m: f64,
        #[serde(default)]
        pivot_y_m: f64,
        theta0_rad: f64,
        omega0_rad_s: f64,
        #[serde(default)]
        small_angle_approximation: bool,
    },
    Collision {
        dimensions: CollisionDimensions,
        bodies: Vec<CollisionBody>,
        restitution: f64,
        #[serde(default)]
        gravity_m_s2: f64,
        #[serde(default)]
        bounds: Option<CollisionBounds>,
    },
    UniformCircularMotion {
        mass_kg: f64,
        #[serde(default)]
        center_x_m: f64,
        #[serde(default)]
        center_y_m: f64,
        radius_m: f64,
        theta0_rad: f64,
        omega_rad_s: f64,
    },
    // Phase 2 — Advanced mechanics
    CoupledSprings {
        masses_kg: Vec<f64>,
        stiffnesses_n_m: Vec<f64>,
        #[serde(default)]
        damping_kg_s: Vec<f64>,
        equilibrium_x_m: Vec<f64>,
        initial_displacements_m: Vec<f64>,
        initial_velocities_m_s: Vec<f64>,
        #[serde(default)]
        y_m: f64,
    },
    DrivenOscillator {
        mass_kg: f64,
        stiffness_n_m: f64,
        damping_kg_s: f64,
        drive_amplitude_n: f64,
        drive_omega_rad_s: f64,
        #[serde(default)]
        drive_phase_rad: f64,
        #[serde(default)]
        equilibrium_x_m: f64,
        x0_m: f64,
        vx0_m_s: f64,
        #[serde(default)]
        y_m: f64,
    },
    RotationalDynamics {
        moment_of_inertia_kg_m2: f64,
        radius_m: f64,
        #[serde(default)]
        center_x_m: f64,
        #[serde(default)]
        center_y_m: f64,
        theta0_rad: f64,
        omega0_rad_s: f64,
        #[serde(default)]
        constant_torque_n_m: f64,
        #[serde(default)]
        viscous_damping_n_m_s: f64,
        #[serde(default)]
        torsion_stiffness_n_m_rad: f64,
        #[serde(default)]
        drive_torque_n_m: f64,
        #[serde(default)]
        drive_omega_rad_s: f64,
    },
    RollingWithoutSlipping {
        mass_kg: f64,
        radius_m: f64,
        shape_factor: f64,
        incline_angle_rad: f64,
        #[serde(default)]
        origin_x_m: f64,
        #[serde(default)]
        origin_y_m: f64,
        s0_m: f64,
        vs0_m_s: f64,
        gravity_m_s2: f64,
        #[serde(default)]
        mu_static: Option<f64>,
    },
    OrbitalNbody {
        #[serde(default = "default_g_const")]
        gravitational_constant: f64,
        #[serde(default)]
        softening_m: f64,
        bodies: Vec<GravityBody>,
    },
    ForceField {
        mass_kg: f64,
        x0_m: f64,
        y0_m: f64,
        vx0_m_s: f64,
        vy0_m_s: f64,
        fields: Vec<ForceFieldElement>,
    },
    CustomOde {
        mass_kg: f64,
        x0_m: f64,
        y0_m: f64,
        vx0_m_s: f64,
        vy0_m_s: f64,
        #[serde(default)]
        expression_mode: CustomExpressionMode,
        ax_expr: String,
        ay_expr: String,
        #[serde(default)]
        potential_energy_expr: Option<String>,
        #[serde(default)]
        parameters: BTreeMap<String, f64>,
    },
    // Phase 3 — Electricity and magnetism
    CoulombNbody {
        #[serde(default = "default_coulomb_const")]
        coulomb_constant: f64,
        #[serde(default)]
        softening_m: f64,
        #[serde(default)]
        external_ex_v_m: f64,
        #[serde(default)]
        external_ey_v_m: f64,
        charges: Vec<ChargeBody>,
    },
    ChargedParticleEm {
        mass_kg: f64,
        charge_c: f64,
        x0_m: f64,
        y0_m: f64,
        #[serde(default)]
        z0_m: f64,
        vx0_m_s: f64,
        vy0_m_s: f64,
        #[serde(default)]
        vz0_m_s: f64,
        #[serde(default)]
        ex_v_m: f64,
        #[serde(default)]
        ey_v_m: f64,
        #[serde(default)]
        ez_v_m: f64,
        #[serde(default)]
        bx_t: f64,
        #[serde(default)]
        by_t: f64,
        #[serde(default)]
        bz_t: f64,
        #[serde(default)]
        gravity_m_s2: f64,
        #[serde(default)]
        source_charges: Vec<FixedPointCharge>,
    },
    Circuit {
        topology: CircuitTopology,
        resistance_ohm: f64,
        #[serde(default)]
        capacitance_f: Option<f64>,
        #[serde(default)]
        inductance_h: Option<f64>,
        source_voltage_v: f64,
        #[serde(default)]
        source_frequency_hz: f64,
        #[serde(default)]
        source_phase_rad: f64,
        #[serde(default)]
        initial_charge_c: f64,
        #[serde(default)]
        initial_current_a: f64,
    },
}

impl PhysicsModel {
    pub fn model_type(&self) -> ModelType {
        match self {
            Self::ConstantAcceleration { .. } => ModelType::ConstantAcceleration,
            Self::Projectile { .. } => ModelType::Projectile,
            Self::FreeFall { .. } => ModelType::FreeFall,
            Self::InclinedPlane { .. } => ModelType::InclinedPlane,
            Self::SpringMass { .. } => ModelType::SpringMass,
            Self::Pendulum { .. } => ModelType::Pendulum,
            Self::Collision { .. } => ModelType::Collision,
            Self::UniformCircularMotion { .. } => ModelType::UniformCircularMotion,
            Self::CoupledSprings { .. } => ModelType::CoupledSprings,
            Self::DrivenOscillator { .. } => ModelType::DrivenOscillator,
            Self::RotationalDynamics { .. } => ModelType::RotationalDynamics,
            Self::RollingWithoutSlipping { .. } => ModelType::RollingWithoutSlipping,
            Self::OrbitalNbody { .. } => ModelType::OrbitalNbody,
            Self::ForceField { .. } => ModelType::ForceField,
            Self::CustomOde { .. } => ModelType::CustomOde,
            Self::CoulombNbody { .. } => ModelType::CoulombNbody,
            Self::ChargedParticleEm { .. } => ModelType::ChargedParticleEm,
            Self::Circuit { .. } => ModelType::Circuit,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SimulationConfig {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    pub name: String,
    pub model: PhysicsModel,
    pub time: TimeSpec,
    #[serde(default)]
    pub solver: SolverConfig,
    #[serde(default)]
    pub energy_reference_y_m: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FrictionState {
    Static,
    Kinetic,
    Free,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ForceKind {
    Gravity,
    Normal,
    StaticFriction,
    KineticFriction,
    Tension,
    Spring,
    LinearDrag,
    QuadraticDrag,
    Applied,
    Electric,
    Magnetic,
    Field,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Application {
    Center,
    Contact,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct ForceComponent {
    pub kind: ForceKind,
    pub force_n: Point,
    pub application: Application,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct BodySample {
    pub t_s: f64,
    pub position_m: Point,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub z_m: Option<f64>,
    pub velocity_m_s: Point,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub vz_m_s: Option<f64>,
    pub acceleration_m_s2: Point,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub az_m_s2: Option<f64>,
    pub force_n: Point,
    /// Individual forces in the same world plane as force_n. Impulses are events.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub forces: Vec<ForceComponent>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fz_n: Option<f64>,
    pub speed_m_s: f64,
    pub momentum_kg_m_s: Point,
    pub kinetic_j: f64,
    pub potential_j: f64,
    pub total_energy_j: f64,
    pub angular_momentum_kg_m2_s: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub angle_rad: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub omega_rad_s: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub alpha_rad_s2: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub torque_n_m: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub incline_s_m: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub incline_v_m_s: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub incline_a_m_s2: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub friction_state: Option<FrictionState>,
}

impl BodySample {
    pub(crate) fn add_force(&mut self, kind: ForceKind, x: f64, y: f64) {
        if x == 0. && y == 0. {
            return;
        }
        let application = match kind {
            ForceKind::Normal | ForceKind::StaticFriction | ForceKind::KineticFriction => {
                Application::Contact
            }
            _ => Application::Center,
        };
        self.forces.push(ForceComponent {
            kind,
            force_n: pt(x, y),
            application,
        });
    }

    #[allow(clippy::too_many_arguments)]
    pub fn planar(
        t_s: f64,
        mass_kg: f64,
        pos: Point,
        vel: Point,
        acc: Point,
        force: Point,
        potential_j: f64,
    ) -> Self {
        let speed_m_s = vel.x.hypot(vel.y);
        let momentum_kg_m_s = pt(mass_kg * vel.x, mass_kg * vel.y);
        let kinetic_j = 0.5 * mass_kg * (vel.x * vel.x + vel.y * vel.y);
        let angular_momentum_kg_m2_s = mass_kg * (pos.x * vel.y - pos.y * vel.x);
        Self {
            t_s,
            position_m: pos,
            z_m: None,
            velocity_m_s: vel,
            vz_m_s: None,
            acceleration_m_s2: acc,
            az_m_s2: None,
            force_n: force,
            forces: Vec::new(),
            fz_n: None,
            speed_m_s,
            momentum_kg_m_s,
            kinetic_j,
            potential_j,
            total_energy_j: kinetic_j + potential_j,
            angular_momentum_kg_m2_s,
            angle_rad: None,
            omega_rad_s: None,
            alpha_rad_s2: None,
            torque_n_m: None,
            incline_s_m: None,
            incline_v_m_s: None,
            incline_a_m_s2: None,
            friction_state: None,
        }
    }

    pub fn is_finite(&self) -> bool {
        self.t_s.is_finite()
            && pt_finite(self.position_m)
            && pt_finite(self.velocity_m_s)
            && pt_finite(self.acceleration_m_s2)
            && pt_finite(self.force_n)
            && self.forces.iter().all(|f| pt_finite(f.force_n))
            && pt_finite(self.momentum_kg_m_s)
            && self.speed_m_s.is_finite()
            && self.kinetic_j.is_finite()
            && self.potential_j.is_finite()
            && self.total_energy_j.is_finite()
            && self.angular_momentum_kg_m2_s.is_finite()
            && [
                self.z_m,
                self.vz_m_s,
                self.az_m_s2,
                self.fz_n,
                self.angle_rad,
                self.omega_rad_s,
                self.alpha_rad_s2,
                self.torque_n_m,
                self.incline_s_m,
                self.incline_v_m_s,
                self.incline_a_m_s2,
            ]
            .into_iter()
            .flatten()
            .all(f64::is_finite)
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SimulatedBodyResult {
    pub id: String,
    pub name: String,
    pub mass_kg: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub charge_c: Option<f64>,
    pub samples: Vec<BodySample>,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct SystemSample {
    pub t_s: f64,
    pub com_position_m: Point,
    pub com_velocity_m_s: Point,
    pub com_acceleration_m_s2: Point,
    pub total_momentum_kg_m_s: Point,
    pub total_angular_momentum_kg_m2_s: f64,
    pub kinetic_j: f64,
    pub potential_j: f64,
    pub total_energy_j: f64,
    pub dissipated_energy_j: f64,
}

impl SystemSample {
    pub fn is_finite(&self) -> bool {
        self.t_s.is_finite()
            && pt_finite(self.com_position_m)
            && pt_finite(self.com_velocity_m_s)
            && pt_finite(self.com_acceleration_m_s2)
            && pt_finite(self.total_momentum_kg_m_s)
            && self.total_angular_momentum_kg_m2_s.is_finite()
            && self.kinetic_j.is_finite()
            && self.potential_j.is_finite()
            && self.total_energy_j.is_finite()
            && self.dissipated_energy_j.is_finite()
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct CircuitSample {
    pub t_s: f64,
    pub charge_c: f64,
    pub current_a: f64,
    pub source_voltage_v: f64,
    pub vr_v: f64,
    pub vc_v: f64,
    pub vl_v: f64,
    pub capacitor_energy_j: f64,
    pub inductor_energy_j: f64,
    pub total_stored_energy_j: f64,
    pub dissipated_energy_j: f64,
    pub power_resistor_w: f64,
    pub power_source_w: f64,
}

impl CircuitSample {
    pub fn is_finite(&self) -> bool {
        [
            self.t_s,
            self.charge_c,
            self.current_a,
            self.source_voltage_v,
            self.vr_v,
            self.vc_v,
            self.vl_v,
            self.capacitor_energy_j,
            self.inductor_energy_j,
            self.total_stored_energy_j,
            self.dissipated_energy_j,
            self.power_resistor_w,
            self.power_source_w,
        ]
        .into_iter()
        .all(f64::is_finite)
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SimulationWarning {
    pub code: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub t_s: Option<f64>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SimulationEvent {
    pub t_s: f64,
    pub kind: String,
    pub description: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ConservationDiagnostics {
    pub energy_expected_conserved: bool,
    pub initial_energy_j: f64,
    pub final_energy_j: f64,
    pub max_energy_drift_j: f64,
    pub relative_energy_drift: Option<f64>,
    pub momentum_expected_conserved: bool,
    pub initial_momentum_kg_m_s: Point,
    pub final_momentum_kg_m_s: Point,
    pub max_momentum_drift_kg_m_s: f64,
    pub angular_momentum_expected_conserved: bool,
    pub initial_angular_momentum_kg_m2_s: f64,
    pub final_angular_momentum_kg_m2_s: f64,
    pub max_angular_momentum_drift_kg_m2_s: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SimulationDiagnostics {
    pub solver_used: SolverMethod,
    pub analytical: bool,
    pub physics_dt_s: f64,
    pub substeps_taken: u64,
    pub sample_count: usize,
    pub stable: bool,
    pub warnings: Vec<SimulationWarning>,
    pub conservation: ConservationDiagnostics,
    pub derived_metrics: BTreeMap<String, f64>,
    pub events: Vec<SimulationEvent>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SimulationResult {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    pub name: String,
    pub model_type: ModelType,
    pub bodies: Vec<SimulatedBodyResult>,
    pub system: Vec<SystemSample>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub circuit: Option<Vec<CircuitSample>>,
    pub diagnostics: SimulationDiagnostics,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ElectricFieldGridSpec {
    pub charges: Vec<FixedPointCharge>,
    #[serde(default = "default_coulomb_const")]
    pub coulomb_constant: f64,
    #[serde(default)]
    pub external_ex_v_m: f64,
    #[serde(default)]
    pub external_ey_v_m: f64,
    pub min_x_m: f64,
    pub max_x_m: f64,
    pub min_y_m: f64,
    pub max_y_m: f64,
    pub nx: usize,
    pub ny: usize,
    #[serde(default = "default_max_field")]
    pub max_field_v_m: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct ElectricFieldPoint {
    pub x_m: f64,
    pub y_m: f64,
    pub ex_v_m: f64,
    pub ey_v_m: f64,
    pub magnitude_v_m: f64,
    pub potential_v: f64,
    pub clamped: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ElectricFieldGridResult {
    pub nx: usize,
    pub ny: usize,
    pub min_x_m: f64,
    pub max_x_m: f64,
    pub min_y_m: f64,
    pub max_y_m: f64,
    pub points: Vec<ElectricFieldPoint>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ExpressionValidation {
    pub valid: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub variables_used: Vec<String>,
    pub instruction_count: usize,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DerivationHints {
    #[serde(default)]
    pub pivot_m: Option<Point>,
    #[serde(default)]
    pub anchor_m: Option<Point>,
    #[serde(default)]
    pub incline_angle_rad: Option<f64>,
    #[serde(default)]
    pub gravity_m_s2: Option<f64>,
    #[serde(default)]
    pub spring_axis: Option<SpringAxis>,
    #[serde(default)]
    pub rest_length_m: Option<f64>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct DerivedInitialConditions {
    pub config: SimulationConfig,
    pub t0_s: f64,
    pub t_end_s: f64,
    pub source_frames_used: Vec<usize>,
    pub method: String,
    pub mass_estimated: bool,
    pub notes: Vec<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ComparisonOptions {
    #[serde(default)]
    pub body_id: Option<String>,
    #[serde(default)]
    pub dense_sample_count: Option<usize>,
    #[serde(default)]
    pub position_uncertainty_m: Option<f64>,
    #[serde(default)]
    pub velocity_uncertainty_m_s: Option<f64>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct MetricFitStats {
    pub count: usize,
    pub unit: String,
    pub rms: f64,
    pub mae: f64,
    pub max_abs_error: f64,
    pub bias: f64,
    pub residual_std: Option<f64>,
    pub r_squared: Option<f64>,
    pub normalized_rms: Option<f64>,
    pub chi_squared: Option<f64>,
    pub reduced_chi_squared: Option<f64>,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct ComparisonSample {
    pub frame: usize,
    pub t_s: f64,
    pub observed_position_m: Option<Point>,
    pub predicted_position_m: Point,
    pub residual_position_m: Option<Point>,
    pub position_error_m: Option<f64>,
    pub observed_velocity_m_s: Option<Point>,
    pub predicted_velocity_m_s: Point,
    pub residual_velocity_m_s: Option<Point>,
    pub observed_acceleration_m_s2: Option<Point>,
    pub predicted_acceleration_m_s2: Point,
    pub residual_acceleration_m_s2: Option<Point>,
    pub observed_kinetic_j: Option<f64>,
    pub predicted_kinetic_j: f64,
    pub residual_kinetic_j: Option<f64>,
    pub observed_angle_rad: Option<f64>,
    pub predicted_angle_rad: Option<f64>,
    pub residual_angle_rad: Option<f64>,
    pub observed_omega_rad_s: Option<f64>,
    pub predicted_omega_rad_s: Option<f64>,
    pub residual_omega_rad_s: Option<f64>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct OverlayPoint {
    pub frame: usize,
    pub t_s: f64,
    pub body_id: String,
    pub world_m: Point,
    pub pixel: Option<Point>,
    pub in_bounds: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct ComparisonStats {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub x: Option<MetricFitStats>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub y: Option<MetricFitStats>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub position_2d: Option<MetricFitStats>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub vx: Option<MetricFitStats>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub vy: Option<MetricFitStats>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ax: Option<MetricFitStats>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ay: Option<MetricFitStats>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kinetic_j: Option<MetricFitStats>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub angle_rad: Option<MetricFitStats>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub omega_rad_s: Option<MetricFitStats>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ExperimentComparison {
    pub tracks: Vec<u32>,
    pub first_frame: usize,
    pub last_frame: usize,
    pub compared_body_id: String,
    pub simulation: SimulationResult,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dense_simulation: Option<SimulationResult>,
    pub samples: Vec<ComparisonSample>,
    pub overlay_pixels: Vec<OverlayPoint>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dense_overlay_pixels: Option<Vec<Point>>,
    pub stats: ComparisonStats,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ParameterMeta {
    pub key: String,
    pub label: String,
    pub unit: String,
    pub default_value: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub min: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max: Option<f64>,
    pub description: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ModelCatalogEntry {
    pub model_type: ModelType,
    pub phase: u8,
    pub category: String,
    pub title: String,
    pub description: String,
    pub implemented: bool,
    pub supported_solvers: Vec<SolverMethod>,
    pub default_solver: SolverMethod,
    pub supports_experiment_overlay: bool,
    pub supports_ic_derivation: bool,
    pub parameters: Vec<ParameterMeta>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SimulationPreset {
    pub id: String,
    pub title: String,
    pub phase: u8,
    pub description: String,
    pub config: SimulationConfig,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SimCatalog {
    pub models: Vec<ModelCatalogEntry>,
    pub presets: Vec<SimulationPreset>,
}
