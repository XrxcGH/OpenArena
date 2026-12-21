package org.firstinspires.ftc.teamcode;

import com.qualcomm.robotcore.eventloop.opmode.LinearOpMode;
import com.qualcomm.robotcore.eventloop.opmode.TeleOp;
import com.qualcomm.robotcore.hardware.DcMotor;
import com.qualcomm.robotcore.hardware.Servo;

/**
 * Groundwork bench OpMode for OpenArena bench tests (B0 to B7). EXPERIMENTAL
 * and UNVERIFIED. Spins bench_motor slowly while running, with no gamepad
 * input, and stops it on STOP. Run it only with the bench rules met.
 */
@TeleOp(name = "GW Bench TeleOp", group = "Bench")
public class GwBenchTeleOp extends LinearOpMode {
    private static final double POWER = 0.3;

    @Override
    public void runOpMode() {
        DcMotor motor = hardwareMap.get(DcMotor.class, "bench_motor");
        Servo servo = hardwareMap.tryGet(Servo.class, "bench_servo");
        motor.setZeroPowerBehavior(DcMotor.ZeroPowerBehavior.BRAKE);
        motor.setPower(0);
        telemetry.addLine("GW Bench TeleOp: INIT. The motor is still.");
        telemetry.update();

        waitForStart();

        long started = System.nanoTime();
        while (opModeIsActive()) {
            motor.setPower(POWER);
            if (servo != null) servo.setPosition(((System.nanoTime() - started) / 1_000_000_000L) % 2 == 0 ? 0.4 : 0.6);
            telemetry.addData("GW Bench TeleOp", "running");
            telemetry.addData("ms", (System.nanoTime() - started) / 1_000_000L);
            telemetry.update();
            idle();
        }
        motor.setPower(0);
    }
}
