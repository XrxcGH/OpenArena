package org.firstinspires.ftc.teamcode;

import com.qualcomm.robotcore.eventloop.opmode.Autonomous;
import com.qualcomm.robotcore.eventloop.opmode.LinearOpMode;
import com.qualcomm.robotcore.hardware.DcMotor;
import com.qualcomm.robotcore.hardware.Servo;

/**
 * Groundwork bench OpMode for OpenArena bench tests (B0, B4). EXPERIMENTAL and
 * UNVERIFIED. Spins bench_motor slowly while running and stops it on STOP.
 * Preselects GW Bench TeleOp, so B4 can check the AUTO to TeleOp hand over.
 * Run it only with the bench rules met: the motor spins free behind a guard.
 */
@Autonomous(name = "GW Bench Auto", group = "Bench", preselectTeleOp = "GW Bench TeleOp")
public class GwBenchAuto extends LinearOpMode {
    private static final double POWER = 0.3;

    @Override
    public void runOpMode() {
        DcMotor motor = hardwareMap.get(DcMotor.class, "bench_motor");
        Servo servo = hardwareMap.tryGet(Servo.class, "bench_servo");
        motor.setZeroPowerBehavior(DcMotor.ZeroPowerBehavior.BRAKE);
        motor.setPower(0);
        telemetry.addLine("GW Bench Auto: INIT. The motor is still.");
        telemetry.update();

        waitForStart();

        long started = System.nanoTime();
        while (opModeIsActive()) {
            motor.setPower(POWER);
            if (servo != null) servo.setPosition(((System.nanoTime() - started) / 1_000_000_000L) % 2 == 0 ? 0.4 : 0.6);
            telemetry.addData("GW Bench Auto", "running");
            telemetry.addData("ms", (System.nanoTime() - started) / 1_000_000L);
            telemetry.update();
            idle();
        }
        motor.setPower(0);
    }
}
