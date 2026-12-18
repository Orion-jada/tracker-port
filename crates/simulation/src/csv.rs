use crate::{ExperimentComparison, SimulationResult};
use std::fmt::Write;

fn push_opt(out: &mut String, val: Option<f64>) {
    out.push(',');
    if let Some(v) = val {
        let _ = write!(out, "{v}");
    }
}

/// Format a standalone simulation result as CSV with explicit SI unit column headers.
pub fn result_to_csv(result: &SimulationResult) -> String {
    if let Some(circuit) = &result.circuit {
        let mut out = String::from(
            "t_s,charge_c,current_a,source_voltage_v,vr_v,vc_v,vl_v,capacitor_energy_j,inductor_energy_j,total_stored_energy_j,dissipated_energy_j,power_resistor_w,power_source_w\n",
        );
        for row in circuit {
            let _ = writeln!(
                out,
                "{},{},{},{},{},{},{},{},{},{},{},{},{}",
                row.t_s,
                row.charge_c,
                row.current_a,
                row.source_voltage_v,
                row.vr_v,
                row.vc_v,
                row.vl_v,
                row.capacitor_energy_j,
                row.inductor_energy_j,
                row.total_stored_energy_j,
                row.dissipated_energy_j,
                row.power_resistor_w,
                row.power_source_w
            );
        }
        return out;
    }

    if result.bodies.len() <= 1 {
        let mut out = String::from(
            "t_s,x_m,y_m,vx_m_s,vy_m_s,ax_m_s2,ay_m_s2,fx_n,fy_n,speed_m_s,px_kg_m_s,py_kg_m_s,kinetic_j,potential_j,total_energy_j,dissipated_energy_j,angular_momentum_kg_m2_s,angle_rad,omega_rad_s,alpha_rad_s2\n",
        );
        if let Some(body) = result.bodies.first() {
            for (s, sys) in body.samples.iter().zip(&result.system) {
                let _ = write!(
                    out,
                    "{},{},{},{},{},{},{},{},{},{},{},{},{},{},{},{},{}",
                    s.t_s,
                    s.position_m.x,
                    s.position_m.y,
                    s.velocity_m_s.x,
                    s.velocity_m_s.y,
                    s.acceleration_m_s2.x,
                    s.acceleration_m_s2.y,
                    s.force_n.x,
                    s.force_n.y,
                    s.speed_m_s,
                    s.momentum_kg_m_s.x,
                    s.momentum_kg_m_s.y,
                    s.kinetic_j,
                    s.potential_j,
                    s.total_energy_j,
                    sys.dissipated_energy_j,
                    s.angular_momentum_kg_m2_s,
                );
                push_opt(&mut out, s.angle_rad);
                push_opt(&mut out, s.omega_rad_s);
                push_opt(&mut out, s.alpha_rad_s2);
                out.push('\n');
            }
        }
        out
    } else {
        // Multi-body CSV: tidy long-form columns + system summary columns per row
        let mut out = String::from(
            "t_s,body_id,body_name,mass_kg,x_m,y_m,vx_m_s,vy_m_s,ax_m_s2,ay_m_s2,fx_n,fy_n,speed_m_s,kinetic_j,potential_j,sys_com_x_m,sys_com_y_m,sys_px_kg_m_s,sys_py_kg_m_s,sys_total_energy_j,sys_dissipated_energy_j\n",
        );
        for (i, sys) in result.system.iter().enumerate() {
            for body in &result.bodies {
                let s = &body.samples[i];
                let clean_name = body.name.replace([',', '\n', '\r'], " ");
                let _ = writeln!(
                    out,
                    "{},{},{},{},{},{},{},{},{},{},{},{},{},{},{},{},{},{},{},{},{}",
                    s.t_s,
                    body.id,
                    clean_name,
                    body.mass_kg,
                    s.position_m.x,
                    s.position_m.y,
                    s.velocity_m_s.x,
                    s.velocity_m_s.y,
                    s.acceleration_m_s2.x,
                    s.acceleration_m_s2.y,
                    s.force_n.x,
                    s.force_n.y,
                    s.speed_m_s,
                    s.kinetic_j,
                    s.potential_j,
                    sys.com_position_m.x,
                    sys.com_position_m.y,
                    sys.total_momentum_kg_m_s.x,
                    sys.total_momentum_kg_m_s.y,
                    sys.total_energy_j,
                    sys.dissipated_energy_j,
                );
            }
        }
        out
    }
}

/// Format combined experimental + theoretical + residual data as CSV for lab reports.
/// Missing experimental measurements stay blank (matching tracker-engine CSV convention).
pub fn comparison_to_csv(comparison: &ExperimentComparison) -> String {
    let mut out = String::from(
        "frame,t_s,obs_x_m,sim_x_m,res_x_m,obs_y_m,sim_y_m,res_y_m,pos_err_m,obs_vx_m_s,sim_vx_m_s,res_vx_m_s,obs_vy_m_s,sim_vy_m_s,res_vy_m_s,obs_ax_m_s2,sim_ax_m_s2,res_ax_m_s2,obs_ay_m_s2,sim_ay_m_s2,res_ay_m_s2,obs_kinetic_j,sim_kinetic_j,res_kinetic_j\n",
    );
    for r in &comparison.samples {
        let _ = write!(out, "{},{}", r.frame, r.t_s);
        push_opt(&mut out, r.observed_position_m.map(|p| p.x));
        let _ = write!(out, ",{}", r.predicted_position_m.x);
        push_opt(&mut out, r.residual_position_m.map(|p| p.x));
        push_opt(&mut out, r.observed_position_m.map(|p| p.y));
        let _ = write!(out, ",{}", r.predicted_position_m.y);
        push_opt(&mut out, r.residual_position_m.map(|p| p.y));
        push_opt(&mut out, r.position_error_m);

        push_opt(&mut out, r.observed_velocity_m_s.map(|p| p.x));
        let _ = write!(out, ",{}", r.predicted_velocity_m_s.x);
        push_opt(&mut out, r.residual_velocity_m_s.map(|p| p.x));
        push_opt(&mut out, r.observed_velocity_m_s.map(|p| p.y));
        let _ = write!(out, ",{}", r.predicted_velocity_m_s.y);
        push_opt(&mut out, r.residual_velocity_m_s.map(|p| p.y));

        push_opt(&mut out, r.observed_acceleration_m_s2.map(|p| p.x));
        let _ = write!(out, ",{}", r.predicted_acceleration_m_s2.x);
        push_opt(&mut out, r.residual_acceleration_m_s2.map(|p| p.x));
        push_opt(&mut out, r.observed_acceleration_m_s2.map(|p| p.y));
        let _ = write!(out, ",{}", r.predicted_acceleration_m_s2.y);
        push_opt(&mut out, r.residual_acceleration_m_s2.map(|p| p.y));

        push_opt(&mut out, r.observed_kinetic_j);
        let _ = write!(out, ",{}", r.predicted_kinetic_j);
        push_opt(&mut out, r.residual_kinetic_j);
        out.push('\n');
    }
    out
}
