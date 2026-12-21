package org.firstinspires.ftc.teamcode;

import com.qualcomm.robotcore.eventloop.opmode.LinearOpMode;
import com.qualcomm.robotcore.eventloop.opmode.TeleOp;
import com.qualcomm.robotcore.hardware.DcMotor;

/**
 * Groundwork bench OpMode for OpenArena bench test B5 variant e. EXPERIMENTAL
 * and UNVERIFIED. It keeps bench_motor running for 800 ms after STOP, on
 * purpose, so the bench can see how a slow OpMode exit shows up in
 * OpenArena's STOP notify time. Never put this OpMode on a competition robot.
 * The SDK ends an OpMode that ignores STOP for too long on its own; 800 ms is
 * kept under that limit so the OpMode ends by itself.
 */
@TeleOp(name = "GW Slow Exit", group = "Bench")
public class GwSlowExit extends LinearOpMode {
    private static final double POWER = 0.3;
    private static final long EXIT_LAG_MS = 800;

    @Override
    public void runOpMode() {
        DcMotor motor = hardwareMap.get(DcMotor.class, "bench_motor");
        motor.setZeroPowerBehavior(DcMotor.ZeroPowerBehavior.BRAKE);
        motor.setPower(0);
        telemetry.addLine("GW Slow Exit: INIT. The motor is still.");
        telemetry.update();

        waitForStart();

        while (opModeIsActive()) {
            motor.setPower(POWER);
            telemetry.addData("GW Slow Exit", "running");
            telemetry.update();
            idle();
        }
        // STOP arrived. Keep the motor running for EXIT_LAG_MS, then stop it.
        long until = System.nanoTime() + EXIT_LAG_MS * 1_000_000L;
        while (System.nanoTime() < until && !Thread.currentThread().isInterrupted()) {
            Thread.yield();
        }
        motor.setPower(0);
    }
}
