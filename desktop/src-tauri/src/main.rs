#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod browser;
mod components;
mod folders;
mod local;
mod native;
mod shell_env;
mod updates;
mod upgrade;
mod workbench;

fn main() {
    native::run();
}
