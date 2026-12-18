//! Safe, sandboxed mathematical expression parser and bytecode evaluator.
//! Performs pure floating-point arithmetic with strict length, depth, and instruction budgets.
//! Zero arbitrary code execution, zero external dependencies, WebAssembly-safe.

use crate::{ExpressionValidation, SimError, types::STANDARD_GRAVITY_M_S2};
use std::collections::{BTreeMap, BTreeSet};
use std::f64::consts::{E, PI, TAU};

const MAX_EXPR_LEN: usize = 2048;
const MAX_DEPTH: usize = 32;
const MAX_INSTRUCTIONS: usize = 512;

/// Built-in state variable slots in fixed evaluation order.
pub const BUILTIN_VARS: &[&str] = &["t", "x", "y", "vx", "vy", "r", "v", "m"];

#[derive(Clone, Copy, Debug)]
pub struct EvalContext<'a> {
    pub t: f64,
    pub x: f64,
    pub y: f64,
    pub vx: f64,
    pub vy: f64,
    pub m: f64,
    pub params: &'a [f64],
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Op {
    PushConst(f64),
    LoadBuiltin(u8),
    LoadParam(u16),
    Neg,
    Add,
    Sub,
    Mul,
    Div,
    Pow,
    Func1(Func1),
    Func2(Func2),
    Func3(Func3),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Func1 {
    Sin,
    Cos,
    Tan,
    Asin,
    Acos,
    Atan,
    Sinh,
    Cosh,
    Tanh,
    Exp,
    Ln,
    Log10,
    Sqrt,
    Cbrt,
    Abs,
    Sign,
    Floor,
    Ceil,
    Step,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Func2 {
    Atan2,
    Pow,
    Min,
    Max,
    Hypot,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Func3 {
    Clamp,
}

#[derive(Clone, Debug)]
pub struct CompiledExpr {
    ops: Vec<Op>,
    variables_used: Vec<String>,
    max_stack: usize,
}

impl CompiledExpr {
    pub fn compile(source: &str, param_names: &[String]) -> Result<Self, SimError> {
        if source.len() > MAX_EXPR_LEN {
            return Err(SimError::InvalidExpression(format!(
                "expression exceeds maximum length of {MAX_EXPR_LEN} characters"
            )));
        }
        let tokens = tokenize(source)?;
        if tokens.is_empty() {
            return Err(SimError::InvalidExpression(
                "expression cannot be empty".into(),
            ));
        }

        let mut param_map = BTreeMap::new();
        for (i, name) in param_names.iter().enumerate() {
            validate_param_name(name)?;
            param_map.insert(name.as_str(), i as u16);
        }

        let mut parser = Parser {
            tokens: &tokens,
            pos: 0,
            ops: Vec::new(),
            vars_used: BTreeSet::new(),
            param_map,
            depth: 0,
        };
        parser.parse_expr(0)?;
        if parser.pos != parser.tokens.len() {
            return Err(SimError::InvalidExpression(format!(
                "unexpected token '{:?}' at position {}",
                parser.tokens[parser.pos], parser.pos
            )));
        }
        if parser.ops.len() > MAX_INSTRUCTIONS {
            return Err(SimError::InvalidExpression(format!(
                "expression exceeds maximum instruction budget ({MAX_INSTRUCTIONS})"
            )));
        }

        let max_stack = compute_max_stack(&parser.ops)?;
        Ok(Self {
            ops: parser.ops,
            variables_used: parser.vars_used.into_iter().collect(),
            max_stack,
        })
    }

    pub fn variables_used(&self) -> &[String] {
        &self.variables_used
    }

    pub fn instruction_count(&self) -> usize {
        self.ops.len()
    }

    /// Evaluate the compiled bytecode using a fixed stack buffer (zero heap allocation in hot loops).
    pub fn eval(&self, ctx: &EvalContext<'_>) -> Result<f64, SimError> {
        let mut stack = [0.0_f64; 64];
        let mut dyn_stack: Vec<f64>;
        let buf: &mut [f64] = if self.max_stack <= stack.len() {
            &mut stack
        } else {
            dyn_stack = vec![0.0; self.max_stack];
            &mut dyn_stack
        };
        let mut sp: usize = 0;

        for &op in &self.ops {
            match op {
                Op::PushConst(c) => {
                    buf[sp] = c;
                    sp += 1;
                }
                Op::LoadBuiltin(idx) => {
                    let val = match idx {
                        0 => ctx.t,
                        1 => ctx.x,
                        2 => ctx.y,
                        3 => ctx.vx,
                        4 => ctx.vy,
                        5 => ctx.x.hypot(ctx.y),
                        6 => ctx.vx.hypot(ctx.vy),
                        7 => ctx.m,
                        _ => unreachable!(),
                    };
                    buf[sp] = val;
                    sp += 1;
                }
                Op::LoadParam(idx) => {
                    buf[sp] = *ctx.params.get(idx as usize).ok_or_else(|| {
                        SimError::InvalidExpression("missing parameter slot".into())
                    })?;
                    sp += 1;
                }
                Op::Neg => {
                    buf[sp - 1] = -buf[sp - 1];
                }
                Op::Add => {
                    sp -= 1;
                    buf[sp - 1] += buf[sp];
                }
                Op::Sub => {
                    sp -= 1;
                    buf[sp - 1] -= buf[sp];
                }
                Op::Mul => {
                    sp -= 1;
                    buf[sp - 1] *= buf[sp];
                }
                Op::Div => {
                    sp -= 1;
                    let denom = buf[sp];
                    if denom == 0.0 {
                        return Err(SimError::NumericalInstability(
                            "division by zero in custom expression".into(),
                        ));
                    }
                    buf[sp - 1] /= denom;
                }
                Op::Pow => {
                    sp -= 1;
                    buf[sp - 1] = buf[sp - 1].powf(buf[sp]);
                }
                Op::Func1(f) => {
                    let a = buf[sp - 1];
                    buf[sp - 1] = match f {
                        Func1::Sin => a.sin(),
                        Func1::Cos => a.cos(),
                        Func1::Tan => a.tan(),
                        Func1::Asin => a.asin(),
                        Func1::Acos => a.acos(),
                        Func1::Atan => a.atan(),
                        Func1::Sinh => a.sinh(),
                        Func1::Cosh => a.cosh(),
                        Func1::Tanh => a.tanh(),
                        Func1::Exp => a.exp(),
                        Func1::Ln => a.ln(),
                        Func1::Log10 => a.log10(),
                        Func1::Sqrt => a.sqrt(),
                        Func1::Cbrt => a.cbrt(),
                        Func1::Abs => a.abs(),
                        Func1::Sign => {
                            if a > 0.0 {
                                1.0
                            } else if a < 0.0 {
                                -1.0
                            } else {
                                0.0
                            }
                        }
                        Func1::Floor => a.floor(),
                        Func1::Ceil => a.ceil(),
                        Func1::Step => {
                            if a >= 0.0 {
                                1.0
                            } else {
                                0.0
                            }
                        }
                    };
                }
                Op::Func2(f) => {
                    sp -= 1;
                    let a = buf[sp - 1];
                    let b = buf[sp];
                    buf[sp - 1] = match f {
                        Func2::Atan2 => a.atan2(b),
                        Func2::Pow => a.powf(b),
                        Func2::Min => a.min(b),
                        Func2::Max => a.max(b),
                        Func2::Hypot => a.hypot(b),
                    };
                }
                Op::Func3(Func3::Clamp) => {
                    sp -= 2;
                    let v = buf[sp - 1];
                    let lo = buf[sp];
                    let hi = buf[sp + 1];
                    if lo > hi {
                        return Err(SimError::NumericalInstability(
                            "clamp(v, lo, hi) called with lo > hi".into(),
                        ));
                    }
                    buf[sp - 1] = v.clamp(lo, hi);
                }
            }
        }

        let result = buf[0];
        if !result.is_finite() {
            return Err(SimError::NumericalInstability(format!(
                "custom expression produced non-finite value at t = {:.6} s",
                ctx.t
            )));
        }
        Ok(result)
    }
}

pub fn validate_param_name(name: &str) -> Result<(), SimError> {
    let mut chars = name.chars();
    let Some(first) = chars.next() else {
        return Err(SimError::InvalidExpression(
            "parameter name cannot be empty".into(),
        ));
    };
    if !(first.is_ascii_alphabetic() || first == '_')
        || !chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
    {
        return Err(SimError::InvalidExpression(format!(
            "invalid parameter identifier '{name}'"
        )));
    }
    if BUILTIN_VARS.contains(&name)
        || lookup_constant(name).is_some()
        || lookup_func(name).is_some()
    {
        return Err(SimError::InvalidExpression(format!(
            "parameter '{name}' shadows a built-in variable, constant, or function"
        )));
    }
    Ok(())
}

pub fn validate_expression(source: &str, parameters: &[String]) -> ExpressionValidation {
    match CompiledExpr::compile(source, parameters) {
        Ok(compiled) => ExpressionValidation {
            valid: true,
            error: None,
            variables_used: compiled.variables_used,
            instruction_count: compiled.ops.len(),
        },
        Err(err) => ExpressionValidation {
            valid: false,
            error: Some(err.to_string()),
            variables_used: Vec::new(),
            instruction_count: 0,
        },
    }
}

#[derive(Debug, Clone, PartialEq)]
enum Token {
    Number(f64),
    Ident(String),
    Plus,
    Minus,
    Star,
    Slash,
    Caret,
    LParen,
    RParen,
    Comma,
}

fn tokenize(source: &str) -> Result<Vec<Token>, SimError> {
    let bytes = source.as_bytes();
    let mut i = 0;
    let mut out = Vec::new();
    while i < bytes.len() {
        let ch = bytes[i] as char;
        if ch.is_ascii_whitespace() {
            i += 1;
            continue;
        }
        match ch {
            '+' => {
                out.push(Token::Plus);
                i += 1;
            }
            '-' => {
                out.push(Token::Minus);
                i += 1;
            }
            '*' => {
                out.push(Token::Star);
                i += 1;
            }
            '/' => {
                out.push(Token::Slash);
                i += 1;
            }
            '^' => {
                out.push(Token::Caret);
                i += 1;
            }
            '(' => {
                out.push(Token::LParen);
                i += 1;
            }
            ')' => {
                out.push(Token::RParen);
                i += 1;
            }
            ',' => {
                out.push(Token::Comma);
                i += 1;
            }
            '0'..='9' | '.' => {
                let start = i;
                let mut seen_dot = false;
                while i < bytes.len() {
                    let c = bytes[i] as char;
                    if c.is_ascii_digit() {
                        i += 1;
                    } else if c == '.' && !seen_dot {
                        seen_dot = true;
                        i += 1;
                    } else {
                        break;
                    }
                }
                if i < bytes.len() && matches!(bytes[i] as char, 'e' | 'E') {
                    let exp_pos = i;
                    i += 1;
                    if i < bytes.len() && matches!(bytes[i] as char, '+' | '-') {
                        i += 1;
                    }
                    let digits_start = i;
                    while i < bytes.len() && (bytes[i] as char).is_ascii_digit() {
                        i += 1;
                    }
                    if i == digits_start {
                        return Err(SimError::InvalidExpression(format!(
                            "malformed scientific notation near byte {exp_pos}"
                        )));
                    }
                }
                let raw = &source[start..i];
                let num: f64 = raw.parse().map_err(|_| {
                    SimError::InvalidExpression(format!("invalid numeric literal '{raw}'"))
                })?;
                if !num.is_finite() {
                    return Err(SimError::InvalidExpression(format!(
                        "numeric literal '{raw}' overflows f64"
                    )));
                }
                out.push(Token::Number(num));
            }
            c if c.is_ascii_alphabetic() || c == '_' => {
                let start = i;
                i += 1;
                while i < bytes.len() {
                    let cc = bytes[i] as char;
                    if cc.is_ascii_alphanumeric() || cc == '_' {
                        i += 1;
                    } else {
                        break;
                    }
                }
                out.push(Token::Ident(source[start..i].to_owned()));
            }
            other => {
                return Err(SimError::InvalidExpression(format!(
                    "disallowed character '{other}' at byte {i}"
                )));
            }
        }
        if out.len() > MAX_INSTRUCTIONS * 2 {
            return Err(SimError::InvalidExpression(
                "expression contains too many tokens".into(),
            ));
        }
    }
    Ok(out)
}

fn lookup_constant(name: &str) -> Option<f64> {
    match name {
        "pi" | "PI" => Some(PI),
        "e" | "E" => Some(E),
        "tau" | "TAU" => Some(TAU),
        "g" => Some(STANDARD_GRAVITY_M_S2),
        _ => None,
    }
}

enum FuncSpec {
    F1(Func1),
    F2(Func2),
    F3(Func3),
}

fn lookup_func(name: &str) -> Option<FuncSpec> {
    Some(match name {
        "sin" => FuncSpec::F1(Func1::Sin),
        "cos" => FuncSpec::F1(Func1::Cos),
        "tan" => FuncSpec::F1(Func1::Tan),
        "asin" => FuncSpec::F1(Func1::Asin),
        "acos" => FuncSpec::F1(Func1::Acos),
        "atan" => FuncSpec::F1(Func1::Atan),
        "sinh" => FuncSpec::F1(Func1::Sinh),
        "cosh" => FuncSpec::F1(Func1::Cosh),
        "tanh" => FuncSpec::F1(Func1::Tanh),
        "exp" => FuncSpec::F1(Func1::Exp),
        "ln" | "log" => FuncSpec::F1(Func1::Ln),
        "log10" => FuncSpec::F1(Func1::Log10),
        "sqrt" => FuncSpec::F1(Func1::Sqrt),
        "cbrt" => FuncSpec::F1(Func1::Cbrt),
        "abs" => FuncSpec::F1(Func1::Abs),
        "sign" => FuncSpec::F1(Func1::Sign),
        "floor" => FuncSpec::F1(Func1::Floor),
        "ceil" => FuncSpec::F1(Func1::Ceil),
        "step" => FuncSpec::F1(Func1::Step),
        "atan2" => FuncSpec::F2(Func2::Atan2),
        "pow" => FuncSpec::F2(Func2::Pow),
        "min" => FuncSpec::F2(Func2::Min),
        "max" => FuncSpec::F2(Func2::Max),
        "hypot" => FuncSpec::F2(Func2::Hypot),
        "clamp" => FuncSpec::F3(Func3::Clamp),
        _ => return None,
    })
}

struct Parser<'a> {
    tokens: &'a [Token],
    pos: usize,
    ops: Vec<Op>,
    vars_used: BTreeSet<String>,
    param_map: BTreeMap<&'a str, u16>,
    depth: usize,
}

impl<'a> Parser<'a> {
    fn peek(&self) -> Option<&Token> {
        self.tokens.get(self.pos)
    }

    fn push_op(&mut self, op: Op) -> Result<(), SimError> {
        if self.ops.len() >= MAX_INSTRUCTIONS {
            return Err(SimError::InvalidExpression(format!(
                "expression exceeds maximum instruction budget ({MAX_INSTRUCTIONS})"
            )));
        }
        self.ops.push(op);
        Ok(())
    }

    fn parse_expr(&mut self, min_bp: u8) -> Result<(), SimError> {
        self.depth += 1;
        if self.depth > MAX_DEPTH {
            return Err(SimError::InvalidExpression(format!(
                "expression exceeds maximum nesting depth ({MAX_DEPTH})"
            )));
        }
        self.parse_prefix()?;

        while let Some(tok) = self.peek() {
            let (l_bp, r_bp, op) = match tok {
                Token::Plus => (10, 11, Op::Add),
                Token::Minus => (10, 11, Op::Sub),
                Token::Star => (20, 21, Op::Mul),
                Token::Slash => (20, 21, Op::Div),
                Token::Caret => (35, 34, Op::Pow), // right-associative
                _ => break,
            };
            if l_bp < min_bp {
                break;
            }
            self.pos += 1;
            self.parse_expr(r_bp)?;
            self.push_op(op)?;
        }

        self.depth -= 1;
        Ok(())
    }

    fn parse_prefix(&mut self) -> Result<(), SimError> {
        let Some(tok) = self.peek().cloned() else {
            return Err(SimError::InvalidExpression(
                "unexpected end of expression".into(),
            ));
        };
        match tok {
            Token::Number(n) => {
                self.pos += 1;
                self.push_op(Op::PushConst(n))
            }
            Token::Plus => {
                self.pos += 1;
                self.parse_expr(30)
            }
            Token::Minus => {
                self.pos += 1;
                self.parse_expr(30)?;
                self.push_op(Op::Neg)
            }
            Token::LParen => {
                self.pos += 1;
                self.parse_expr(0)?;
                match self.peek() {
                    Some(Token::RParen) => {
                        self.pos += 1;
                        Ok(())
                    }
                    _ => Err(SimError::InvalidExpression(
                        "missing closing parenthesis ')'".into(),
                    )),
                }
            }
            Token::Ident(name) => {
                self.pos += 1;
                if matches!(self.peek(), Some(Token::LParen)) {
                    let func = lookup_func(&name).ok_or_else(|| {
                        SimError::InvalidExpression(format!("unknown function '{name}'"))
                    })?;
                    self.pos += 1; // consume '('
                    let expected_args = match func {
                        FuncSpec::F1(_) => 1,
                        FuncSpec::F2(_) => 2,
                        FuncSpec::F3(_) => 3,
                    };
                    for arg_i in 0..expected_args {
                        if arg_i > 0 {
                            match self.peek() {
                                Some(Token::Comma) => self.pos += 1,
                                _ => {
                                    return Err(SimError::InvalidExpression(format!(
                                        "function '{name}' expects {expected_args} argument(s)"
                                    )));
                                }
                            }
                        }
                        self.parse_expr(0)?;
                    }
                    match self.peek() {
                        Some(Token::RParen) => self.pos += 1,
                        _ => {
                            return Err(SimError::InvalidExpression(format!(
                                "expected ')' after arguments to '{name}'"
                            )));
                        }
                    }
                    match func {
                        FuncSpec::F1(f) => self.push_op(Op::Func1(f)),
                        FuncSpec::F2(f) => self.push_op(Op::Func2(f)),
                        FuncSpec::F3(f) => self.push_op(Op::Func3(f)),
                    }
                } else if let Some(slot) = BUILTIN_VARS.iter().position(|&v| v == name) {
                    self.vars_used.insert(name);
                    self.push_op(Op::LoadBuiltin(slot as u8))
                } else if let Some(&slot) = self.param_map.get(name.as_str()) {
                    self.vars_used.insert(name);
                    self.push_op(Op::LoadParam(slot))
                } else if let Some(c) = lookup_constant(&name) {
                    self.push_op(Op::PushConst(c))
                } else {
                    Err(SimError::InvalidExpression(format!(
                        "unknown variable or constant '{name}'"
                    )))
                }
            }
            other => Err(SimError::InvalidExpression(format!(
                "unexpected token '{other:?}'"
            ))),
        }
    }
}

fn compute_max_stack(ops: &[Op]) -> Result<usize, SimError> {
    let mut sp: isize = 0;
    let mut max_sp: isize = 0;
    for &op in ops {
        let delta: isize = match op {
            Op::PushConst(_) | Op::LoadBuiltin(_) | Op::LoadParam(_) => 1,
            Op::Neg | Op::Func1(_) => 0,
            Op::Add | Op::Sub | Op::Mul | Op::Div | Op::Pow | Op::Func2(_) => -1,
            Op::Func3(_) => -2,
        };
        sp += delta;
        if sp <= 0 {
            return Err(SimError::InvalidExpression(
                "internal stack underflow during expression compilation".into(),
            ));
        }
        max_sp = max_sp.max(sp);
    }
    if sp != 1 {
        return Err(SimError::InvalidExpression(
            "malformed expression stack balance".into(),
        ));
    }
    Ok(max_sp as usize)
}
