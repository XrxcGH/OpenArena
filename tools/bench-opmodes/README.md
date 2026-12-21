# Bench OpModes

Groundwork-written OpModes for OpenArena's bench tests B0 to B7. Robot control
in OpenArena is experimental and unverified. These OpModes are for a
Groundwork Control Hub on the bench, run by adults, with the bench rules met.
They are not team code and not the FTC SDK samples.

| OpMode | Kind | Used by | What it does |
| --- | --- | --- | --- |
| GW Bench Auto | Autonomous, group Bench | B0, B4 | Spins `bench_motor` at 30 percent power while running. Preselects GW Bench TeleOp. |
| GW Bench TeleOp | TeleOp, group Bench | B0 to B7 | Spins `bench_motor` at 30 percent power while running. Reads no gamepad. |
| GW Slow Exit | TeleOp, group Bench | B5 variant e only | Keeps `bench_motor` running for 800 ms after STOP, on purpose. |

## Hardware

- One motor, configured as `bench_motor`, spinning free with nothing attached, behind a guard, or the robot on blocks.
- Optional: one servo, configured as `bench_servo`. The bench OpModes move it slowly while running so the camera sees START. They run without it.
- A person at the robot's power switch during every test.
- A camera at 240 frames per second with the motor in view.

## Put them on the hub with OnBot Java

1. Join the hub's Wi-Fi from a laptop and open the Robot Controller console in a browser.
2. Open OnBot Java.
3. For each `.java` file here, make a new file in `org/firstinspires/ftc/teamcode` with the same name, and paste the file in.
4. Build. Fix any message about the hardware names by checking the active configuration.
5. On the Driver Hub, check that the three OpModes appear in the Bench group.

The OpModes need a recent FTC SDK: `preselectTeleOp` and `hardwareMap.tryGet` are SDK features. Record the SDK and Robot Controller app versions on the hub card in OpenArena; B2 reads them from the hub.

## Rules

- Never copy GW Slow Exit to a competition robot. It ignores STOP for 800 ms on purpose.
- Change none of these OpModes between bench runs. If one changes, run the bench again.
- OpenArena never starts a system OpMode, and it never asks for or stores the hub Wi-Fi password.
