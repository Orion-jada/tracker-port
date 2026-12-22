use crate::{
    Analysis, Calibration, CameraMotion, CameraPose, Clip, EdgeGuide, Error, GuideKind,
    LengthGuide, Mark, Media, Point, Project, View, ViewGuides, ViewReport, project,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, VecDeque};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Track {
    pub id: u32,
    pub name: String,
    pub mass_kg: Option<f64>,
    pub marks: Vec<Mark>,
    /// Scores for automatically observed frames. Manual corrections remove the score.
    #[serde(default)]
    pub automatic: BTreeMap<usize, f64>,
}

impl Track {
    fn check_properties(name: &str, mass: Option<f64>) -> Result<(), Error> {
        if name.trim().is_empty()
            || name.chars().any(char::is_control)
            || mass.is_some_and(|m| !m.is_finite() || m <= 0.)
        {
            return Err(Error::TrackProperties);
        }
        Ok(())
    }
    pub fn pixel(&self, frame: usize) -> Option<Point> {
        self.marks
            .binary_search_by_key(&frame, |m| m.frame)
            .ok()
            .map(|i| self.marks[i].pixel)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Ruler {
    pub a: Point,
    pub b: Point,
    pub length_m: f64,
}

impl Ruler {
    fn scale(self, media: &Media, view: Option<View>) -> Result<f64, Error> {
        if !media.contains_pixel(self.a)
            || !media.contains_pixel(self.b)
            || !self.length_m.is_finite()
            || self.length_m <= 0.
        {
            return Err(Error::Calibration);
        }
        let flat = |p| view.map_or(p, |v| v.flatten(p));
        let (a, b) = (flat(self.a), flat(self.b));
        let scale = (b.x - a.x).hypot(b.y - a.y) / self.length_m;
        if !scale.is_finite() || scale <= 0. {
            return Err(Error::Calibration);
        }
        Ok(scale)
    }
}

/// Persist only observations and settings. All physics is derived from this data.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Experiment {
    pub media: Media,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub camera_motion: Option<CameraMotion>,
    pub clip: Clip,
    pub calibration: Option<Calibration>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ruler: Option<Ruler>,
    /// Evidence behind `calibration.view`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub view_guides: Option<ViewGuides>,
    pub tracks: Vec<Track>,
}

impl TryFrom<Project> for Experiment {
    type Error = Error;
    fn try_from(p: Project) -> Result<Self, Error> {
        p.validate()?;
        Ok(Self {
            media: p.media,
            camera_motion: None,
            clip: p.clip,
            calibration: p.calibration,
            ruler: None,
            view_guides: None,
            tracks: vec![Track {
                id: 1,
                name: "Object 1".into(),
                mass_kg: None,
                marks: p.marks,
                automatic: BTreeMap::new(),
            }],
        })
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum Edit {
    ClearCameraMotion,
    SetClip {
        clip: Clip,
    },
    SetCalibration {
        calibration: Option<Calibration>,
    },
    Calibrate {
        a: Point,
        b: Point,
        length_m: f64,
        origin_px: Point,
        angle_rad: f64,
    },
    /// The same real length at another place in the picture.
    AddLength {
        frame: usize,
        a: Point,
        b: Point,
    },
    RemoveGuide {
        kind: GuideKind,
        index: usize,
    },
    ClearView,
    AddTrack {
        id: u32,
        name: String,
        mass_kg: Option<f64>,
    },
    SetTrack {
        id: u32,
        name: String,
        mass_kg: Option<f64>,
    },
    DeleteTrack {
        id: u32,
    },
    Place {
        track: u32,
        frame: usize,
        pixel: Point,
    },
    Erase {
        track: u32,
        frame: usize,
    },
    Clear {
        track: u32,
    },
    Undo,
    Redo,
}

// A delta is its own inverse after swapping. Dragging a point stores one
// previous coordinate, never another copy of the video timeline.
#[derive(Debug)]
enum Change {
    Camera(Option<CameraMotion>),
    Clip(Clip),
    Calibration(Option<Calibration>, Option<Ruler>, Option<ViewGuides>),
    Properties(usize, String, Option<f64>),
    Track(usize, Option<Track>),
    Points(usize, Vec<PointChange>),
    // Changes on distinct tracks commute, including when swapped for undo.
    // A camera change and the view refitted to it touch separate fields.
    Batch(Vec<Change>),
}

#[derive(Debug)]
struct PointChange {
    frame: usize,
    pixel: Option<Point>,
    score: Option<f64>,
}
impl PointChange {
    fn erase(frame: usize) -> Self {
        Self {
            frame,
            pixel: None,
            score: None,
        }
    }
}

impl Change {
    fn swap(&mut self, e: &mut Experiment) {
        use std::mem::swap;
        match self {
            Self::Batch(changes) => {
                for change in changes {
                    change.swap(e);
                }
            }
            Self::Clip(value) => swap(value, &mut e.clip),
            Self::Camera(value) => swap(value, &mut e.camera_motion),
            Self::Calibration(value, ruler, guides) => {
                swap(guides, &mut e.view_guides);
                swap(value, &mut e.calibration);
                swap(ruler, &mut e.ruler);
            }
            Self::Properties(i, name, mass) => {
                let track = &mut e.tracks[*i];
                swap(name, &mut track.name);
                swap(mass, &mut track.mass_kg);
            }
            Self::Track(i, t) => match t.take() {
                Some(track) => e.tracks.insert(*i, track),
                None => *t = Some(e.tracks.remove(*i)),
            },
            Self::Points(i, points) => {
                let Track {
                    marks, automatic, ..
                } = &mut e.tracks[*i];
                // Insertion in ascending order, removal in descending order.
                if points.iter().all(|p| p.pixel.is_none()) {
                    points.sort_unstable_by_key(|p| std::cmp::Reverse(p.frame));
                } else {
                    points.sort_unstable_by_key(|p| p.frame);
                }
                for PointChange {
                    frame,
                    pixel,
                    score,
                } in points
                {
                    *score = match *score {
                        Some(value) => automatic.insert(*frame, value),
                        None => automatic.remove(frame),
                    };
                    match (marks.binary_search_by_key(frame, |m| m.frame), *pixel) {
                        (Ok(j), Some(p)) => {
                            *pixel = Some(std::mem::replace(&mut marks[j].pixel, p))
                        }
                        (Ok(j), None) => *pixel = Some(marks.remove(j).pixel),
                        (Err(j), Some(p)) => {
                            marks.insert(
                                j,
                                Mark {
                                    frame: *frame,
                                    pixel: p,
                                },
                            );
                            *pixel = None;
                        }
                        (Err(_), None) => unreachable!("history follows validated edits"),
                    }
                }
            }
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize)]
pub struct History {
    pub revision: u64,
    pub can_undo: bool,
    pub can_redo: bool,
    pub dirty: bool,
}

#[derive(Debug)]
struct Step {
    change: Change,
    other_state: u64,
}

#[derive(Debug)]
pub struct Session {
    experiment: Experiment,
    past: VecDeque<Step>,
    future: Vec<Step>,
    // Revision always increases, even when undo restores a saved state.
    revision: u64,
    current: u64,
    saved: Option<u64>,
}

impl Session {
    pub fn new(media: Media) -> Result<Self, Error> {
        let mut s = Self::load(Project::new(media)?.try_into()?)?;
        s.saved = None;
        Ok(s)
    }

    pub fn load(mut experiment: Experiment) -> Result<Self, Error> {
        let e = &mut experiment;
        e.media.validate()?;
        if let Some(motion) = &e.camera_motion {
            motion.validate(&e.media)?;
        }
        e.clip.validate(&e.media)?;
        if let Some(cal) = e.calibration {
            cal.validate()?;
            if let Some(view) = cal.view {
                view.validate(&e.media)?;
            }
        }
        if let Some(guides) = &e.view_guides {
            guides.validate(&e.media)?;
        }
        if let Some(ruler) = e.ruler {
            let cal = e.calibration.ok_or(Error::Calibration)?;
            let expected = cal.pixels_per_meter;
            let scale = ruler.scale(&e.media, cal.view)?;
            if (scale - expected).abs() > expected * 1e-10 {
                return Err(Error::Calibration);
            }
        }
        if e.tracks.is_empty() {
            return Err(Error::LastTrack);
        }
        let mut ids = BTreeSet::new();
        for t in &mut e.tracks {
            if !ids.insert(t.id) {
                return Err(Error::Track(t.id));
            }
            Track::check_properties(&t.name, t.mass_kg)?;
            t.marks.sort_unstable_by_key(|m| m.frame);
            let mut last = None;
            for m in &t.marks {
                e.media.validate_mark(*m)?;
                if Some(m.frame) == last {
                    return Err(Error::Mark(m.frame));
                }
                last = Some(m.frame);
            }
            for (&frame, score) in &t.automatic {
                if t.pixel(frame).is_none() || !(0.0..=1.).contains(score) {
                    return Err(Error::Mark(frame));
                }
            }
        }
        Ok(Self {
            experiment,
            past: VecDeque::new(),
            future: Vec::new(),
            revision: 0,
            current: 0,
            saved: Some(0),
        })
    }

    pub fn experiment(&self) -> &Experiment {
        &self.experiment
    }
    pub fn time_at(&self, frame: usize) -> Result<f64, Error> {
        let e = &self.experiment;
        if !e.clip.includes(frame) {
            return Err(Error::Step(frame));
        }
        Ok(e.clip.time(frame, &e.media))
    }
    pub fn mark_saved(&mut self) {
        self.saved = Some(self.current);
    }
    pub fn mark_unsaved(&mut self) {
        self.saved = None;
        self.revision += 1;
    }
    pub fn history(&self) -> History {
        History {
            revision: self.revision,
            can_undo: !self.past.is_empty(),
            can_redo: !self.future.is_empty(),
            dirty: self.saved != Some(self.current),
        }
    }

    fn index(&self, id: u32) -> Result<usize, Error> {
        self.experiment
            .tracks
            .iter()
            .position(|t| t.id == id)
            .ok_or(Error::Track(id))
    }

    pub fn track(&self, id: u32) -> Result<&Track, Error> {
        Ok(&self.experiment.tracks[self.index(id)?])
    }

    pub fn analyze(&self, id: u32) -> Result<Analysis, Error> {
        let e = &self.experiment;
        project::analyze(
            &e.media,
            e.clip,
            e.calibration,
            &self.track(id)?.marks,
            e.camera_motion.as_ref(),
        )
    }

    pub fn camera_pose(&self, frame: usize) -> Option<CameraPose> {
        let e = self.experiment();
        match &e.camera_motion {
            Some(motion) => motion.poses.get(frame).copied().flatten(),
            None => (frame < e.media.timestamps.len()).then(CameraPose::default),
        }
    }

    pub fn set_camera_motion(&mut self, motion: CameraMotion) -> Result<(), Error> {
        motion.validate(&self.experiment.media)?;
        if self.experiment.camera_motion.as_ref() != Some(&motion) {
            self.commit(self.camera_change(Some(motion)));
        }
        Ok(())
    }

    // Guides are drawn on several frames, so camera motion moves them relative
    // to each other. Keep the previous correction if they no longer agree.
    fn camera_change(&self, motion: Option<CameraMotion>) -> Change {
        let e = &self.experiment;
        let view = e
            .view_guides
            .clone()
            .and_then(|g| self.view_change(g, motion.as_ref()).ok());
        match view {
            Some(view) => Change::Batch(vec![Change::Camera(motion), view]),
            None => Change::Camera(motion),
        }
    }

    fn view_change(
        &self,
        guides: ViewGuides,
        motion: Option<&CameraMotion>,
    ) -> Result<Change, Error> {
        let e = &self.experiment;
        let cal = e
            .calibration
            .ok_or(Error::View("set the scale with the ruler first"))?;
        let mut cal = cal.with_view(guides.solve(&e.media, motion)?);
        if let Some(ruler) = e.ruler {
            cal.pixels_per_meter = ruler.scale(&e.media, cal.view)?;
        }
        cal.validate()?;
        Ok(Change::Calibration(
            Some(cal),
            e.ruler,
            (!guides.is_empty()).then_some(guides),
        ))
    }

    fn set_guides(&mut self, guides: ViewGuides) -> Result<(), Error> {
        let change = self.view_change(guides, self.experiment.camera_motion.as_ref())?;
        self.commit(change);
        Ok(())
    }

    /// Add an edge traced along something straight, in one frame of the movie.
    pub fn add_edge(&mut self, edge: EdgeGuide) -> Result<(), Error> {
        let mut guides = self.experiment.view_guides.clone().unwrap_or_default();
        guides.edges.push(edge);
        self.set_guides(guides)
    }

    pub fn view_report(&self) -> Option<ViewReport> {
        let e = &self.experiment;
        e.view_guides
            .as_ref()?
            .report(e.calibration?.view, e.camera_motion.as_ref())
            .ok()
    }

    fn commit(&mut self, mut change: Change) {
        change.swap(&mut self.experiment);
        self.past.push_back(Step {
            change,
            other_state: self.current,
        });
        if self.past.len() > 256 {
            self.past.pop_front();
        }
        self.future.clear();
        self.revision += 1;
        self.current = self.revision;
    }

    /// Validate the entire batch before changing anything. Used for tracking runs.
    pub fn place_many(&mut self, id: u32, marks: &[Mark]) -> Result<(), Error> {
        self.place(id, marks.iter().map(|&m| (m, None)))
    }

    pub fn place_automatic(&mut self, id: u32, points: &[(Mark, f64)]) -> Result<(), Error> {
        self.place_automatic_batch([(id, points)])
    }

    /// One revision for a shared video pass. Validate even the last track
    /// before exposing any marks, and never overwrite a previous observation.
    pub fn place_automatic_batch<'a>(
        &mut self,
        runs: impl IntoIterator<Item = (u32, &'a [(Mark, f64)])>,
    ) -> Result<(), Error> {
        let mut ids = BTreeSet::new();
        let mut changes = Vec::new();
        for (id, points) in runs {
            if !ids.insert(id) {
                return Err(Error::Track(id));
            }
            if let Some(change) =
                self.prepare_points(id, points.iter().map(|&(m, s)| (m, Some(s))))?
            {
                changes.push(change);
            }
        }
        match changes.len() {
            0 => (),
            1 => self.commit(changes.pop().unwrap()),
            _ => self.commit(Change::Batch(changes)),
        }
        Ok(())
    }

    fn place(
        &mut self,
        id: u32,
        marks: impl Iterator<Item = (Mark, Option<f64>)>,
    ) -> Result<(), Error> {
        if let Some(change) = self.prepare_points(id, marks)? {
            self.commit(change);
        }
        Ok(())
    }

    fn prepare_points(
        &self,
        id: u32,
        marks: impl Iterator<Item = (Mark, Option<f64>)>,
    ) -> Result<Option<Change>, Error> {
        let i = self.index(id)?;
        let e = &self.experiment;
        let mut seen = BTreeSet::new();
        let mut points = Vec::new();
        for (m, score) in marks {
            e.media.validate_mark(m)?;
            if !e.clip.includes(m.frame) {
                return Err(Error::Step(m.frame));
            }
            let track = &e.tracks[i];
            if !seen.insert(m.frame)
                || score.is_some_and(|s| !(0.0..=1.).contains(&s) || track.pixel(m.frame).is_some())
            {
                return Err(Error::Mark(m.frame));
            }
            if track.pixel(m.frame) != Some(m.pixel)
                || track.automatic.get(&m.frame).copied() != score
            {
                points.push(PointChange {
                    frame: m.frame,
                    pixel: Some(m.pixel),
                    score,
                });
            }
        }
        Ok((!points.is_empty()).then_some(Change::Points(i, points)))
    }

    pub fn edit(&mut self, edit: Edit) -> Result<(), Error> {
        let e = &self.experiment;
        let change = match edit {
            Edit::ClearCameraMotion => {
                if e.camera_motion.is_none() {
                    return Ok(());
                }
                self.camera_change(None)
            }
            Edit::AddLength { frame, a, b } => {
                let mut guides = e.view_guides.clone().unwrap_or_default();
                guides.lengths.push(LengthGuide { frame, a, b });
                return self.set_guides(guides);
            }
            Edit::RemoveGuide { kind, index } => {
                let mut guides = e.view_guides.clone().unwrap_or_default();
                let n = match kind {
                    GuideKind::Edge => guides.edges.len(),
                    GuideKind::Length => guides.lengths.len(),
                };
                if index >= n {
                    return Err(Error::View("that guide is already gone"));
                }
                match kind {
                    GuideKind::Edge => drop(guides.edges.remove(index)),
                    GuideKind::Length => drop(guides.lengths.remove(index)),
                }
                return self.set_guides(guides);
            }
            Edit::ClearView => {
                if e.view_guides.is_none() && e.calibration.is_none_or(|c| c.view.is_none()) {
                    return Ok(());
                }
                return self.set_guides(ViewGuides::default());
            }
            Edit::Undo | Edit::Redo => {
                let undo = matches!(edit, Edit::Undo);
                let mut step = if undo {
                    self.past.pop_back()
                } else {
                    self.future.pop()
                }
                .ok_or(Error::History)?;
                step.change.swap(&mut self.experiment);
                std::mem::swap(&mut step.other_state, &mut self.current);
                if undo {
                    self.future.push(step);
                } else {
                    self.past.push_back(step);
                }
                self.revision += 1;
                return Ok(());
            }
            Edit::SetClip { clip } => {
                clip.validate(&e.media)?;
                if clip == e.clip {
                    return Ok(());
                }
                Change::Clip(clip)
            }
            Edit::Calibrate {
                a,
                b,
                length_m,
                origin_px,
                angle_rad,
            } => {
                let ruler = Ruler { a, b, length_m };
                let view = e.calibration.and_then(|c| c.view);
                let calibration = Calibration {
                    origin_px,
                    angle_rad,
                    pixels_per_meter: ruler.scale(&e.media, view)?,
                    view,
                };
                calibration.validate()?;
                if e.ruler == Some(ruler) && e.calibration == Some(calibration) {
                    return Ok(());
                }
                Change::Calibration(Some(calibration), Some(ruler), e.view_guides.clone())
            }
            Edit::SetCalibration { mut calibration } => {
                if let Some(cal) = &mut calibration {
                    // The view only follows from its guides, never from this edit.
                    cal.view = e.calibration.and_then(|c| c.view);
                    cal.validate()?;
                }
                if calibration == e.calibration {
                    return Ok(());
                }
                let ruler = e.ruler.filter(|_| {
                    e.calibration
                        .zip(calibration)
                        .is_some_and(|(a, b)| a.pixels_per_meter == b.pixels_per_meter)
                });
                let guides = calibration.and(e.view_guides.clone());
                Change::Calibration(calibration, ruler, guides)
            }
            Edit::AddTrack { id, name, mass_kg } => {
                if self.index(id).is_ok() {
                    return Err(Error::Track(id));
                }
                Track::check_properties(&name, mass_kg)?;
                Change::Track(
                    e.tracks.len(),
                    Some(Track {
                        id,
                        name,
                        mass_kg,
                        marks: Vec::new(),
                        automatic: BTreeMap::new(),
                    }),
                )
            }
            Edit::SetTrack { id, name, mass_kg } => {
                let t = self.track(id)?;
                Track::check_properties(&name, mass_kg)?;
                if name == t.name && mass_kg == t.mass_kg {
                    return Ok(());
                }
                Change::Properties(self.index(id)?, name, mass_kg)
            }
            Edit::DeleteTrack { id } => {
                let i = self.index(id)?;
                if e.tracks.len() == 1 {
                    return Err(Error::LastTrack);
                }
                Change::Track(i, None)
            }
            Edit::Place {
                track,
                frame,
                pixel,
            } => return self.place_many(track, &[Mark { frame, pixel }]),
            Edit::Erase { track, frame } => {
                if frame >= e.media.timestamps.len() {
                    return Err(Error::Mark(frame));
                }
                if self.track(track)?.pixel(frame).is_none() {
                    return Ok(());
                }
                Change::Points(self.index(track)?, vec![PointChange::erase(frame)])
            }
            Edit::Clear { track } => {
                let t = self.track(track)?;
                if t.marks.is_empty() {
                    return Ok(());
                }
                Change::Points(
                    self.index(track)?,
                    t.marks
                        .iter()
                        .map(|m| PointChange::erase(m.frame))
                        .collect(),
                )
            }
        };
        self.commit(change);
        Ok(())
    }
}
