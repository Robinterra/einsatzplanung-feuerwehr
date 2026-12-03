import { mkdir, 
    writeFile 
} from "node:fs/promises";
import path from "node:path";
import { getAssignedVehicles, 
    getAvailableMemberWithQualifications 
} from "../db/queries";
import { Alarm } from "../divera/alarm";
import { assignMembersToVehicles } from "./assignmentAlgo";
import { setPresence } from "@/lib/controlling/queries";
import { verifyMemberIsMissonReady } from "@/lib/algorithms/rules"
import { getDBIdsOfMembers, 
    checkForSquadron, 
    checkForFullVehicle, 
    longestMemberWaitingTime, 
    getVehiclesWithSeats, 
    countEmpytRequiredSeats,
} from "@/lib/db/queries";

export type AssignmentAlgorithm = (
    vehicles: string[],
    signal?: AbortSignal,
) => Promise<boolean>;

export async function startAssignment(
    alarm: Alarm,
    signal?: AbortSignal,
    algorithm: AssignmentAlgorithm = assignMembersToVehicles,
    memberIds?: string[],
)
{
    let vehiclesToBeAssigned = alarm.vehicles;
    const startingTime = Date.now();
    console.log("Einteilungszyklus gestartet");
    let i = 1;
    const longestWaitingTimes : Map<number, number> = new Map();
    const membersWithoutSeat : number[] = [];
    const cyclesTillSquadron : Map<string, number> = new Map();
    const cyclesTillFullVehicle : Map<string, number> = new Map();
    let membersWithWaitingCycles : Map<string, number> = new Map();

    while (!signal?.aborted) 
    {
        const assignedVehicles = await getAssignedVehicles();
        const assignedVehicleIds = new Set(assignedVehicles.map(v => v.id));
        console.log("assaigned:", assignedVehicleIds)
        vehiclesToBeAssigned = vehiclesToBeAssigned.filter((vehicleId) => !assignedVehicleIds.has(vehicleId),);//schon eingeteilte Fahrzeuge werden direkt aus den einzuteilenden Fahrzeugen genommen
        console.log("Zyklus %d. Noch nicht assiged:", i, vehiclesToBeAssigned);
        const currentMemberIds = memberIds?.[i - 1];
        if (currentMemberIds !== undefined) {
            const processedMemberIds = currentMemberIds
                .split(",")
                .map((memberId) => memberId.trim())
                .filter((memberId) => memberId.length > 0);
            if (processedMemberIds.length > 0) {
                const dbMemberIds = await getDBIdsOfMembers(processedMemberIds);
                await setPresence(dbMemberIds, true);
            }
        }

        const assignmentFinished = await algorithm(vehiclesToBeAssigned, signal);

        await new Promise<void>
        (
            (resolve) => 
            {
            const timeout = setTimeout(resolve, 2_000);
            signal?.addEventListener("abort", () => 
                {
                    clearTimeout(timeout); 
                    resolve();
                },
                { once: true }
            );
            }
        );

        let countMembersWithoutSeat : number = 0;
        const members = await getAvailableMemberWithQualifications();
        for (const member of members) {
            if (verifyMemberIsMissonReady(member)) {
                countMembersWithoutSeat += 1;
            }
        }
        membersWithoutSeat.push(countMembersWithoutSeat);

        membersWithWaitingCycles = await longestMemberWaitingTime(membersWithWaitingCycles);
        longestWaitingTimes.set(i, Math.max(...membersWithWaitingCycles.values(), 0));

        const vehiclesWithSeats = await getVehiclesWithSeats(vehiclesToBeAssigned);
        for (const vehicle of vehiclesWithSeats) {
            if (vehicle.opta === "09-46-56" || vehicle.opta === "80-44-01") {
                const hasSquadron = await checkForSquadron(vehicle);
                if (cyclesTillSquadron.has(vehicle.opta) && !hasSquadron) {
                    cyclesTillSquadron.delete(vehicle.opta);
                } else if (!cyclesTillSquadron.has(vehicle.opta) && hasSquadron) {
                    cyclesTillSquadron.set(vehicle.opta, i);
                }
            }
            const isFull = await checkForFullVehicle(vehicle);
            if (cyclesTillFullVehicle.has(vehicle.opta) && !isFull) {
                cyclesTillFullVehicle.delete(vehicle.opta);
            } else if (!cyclesTillFullVehicle.has(vehicle.opta) && isFull) {
                cyclesTillFullVehicle.set(vehicle.opta, i);
            }
        }

        i++;

        if (signal?.aborted) {
            console.log("Abbruch");
            console.log("Dauer der Einteilung: ", Date.now() - startingTime, "ms");
            console.log("Anzahl Member ohne Sitz (über Zeit): ", membersWithoutSeat);
            await calculateResults(alarm, longestWaitingTimes, cyclesTillSquadron, cyclesTillFullVehicle, membersWithoutSeat, "aborted");
            return;
        }

        if (assignmentFinished) {
            console.log("Fertig");
            console.log("Dauer der Einteilung: ", Date.now() - startingTime, "ms");
            console.log("Anzahl Member ohne Sitz (über Zeit): ", membersWithoutSeat);
            await calculateResults(alarm, longestWaitingTimes, cyclesTillSquadron, cyclesTillFullVehicle, membersWithoutSeat, "finished");
            return;
        }

    }
    console.log("Dauer der Einteilung: ", Date.now() - startingTime, "ms");
    console.log("Anzahl Member ohne Sitz (über Zeit): ", membersWithoutSeat);
    await calculateResults(alarm, longestWaitingTimes, cyclesTillSquadron, cyclesTillFullVehicle, membersWithoutSeat, "aborted");
    return;
}

async function calculateResults(
    alarm: Alarm,
    longestWaitingTimes: Map<number, number>,
    cyclesTillSquadron : Map<string, number>,
    cyclesTillFullVehicle : Map<string, number>,
    membersWithoutSeatOverTime: number[],
    status: "finished" | "aborted",
) {
    const timeFinishedAssignement : number = Date.now();
    let unassignedRequiredSeats : number = 0;

    const vehiclesWithSeats = await getVehiclesWithSeats(alarm.vehicles);
    for (const vehicle of vehiclesWithSeats) {
        unassignedRequiredSeats += await countEmpytRequiredSeats(vehicle);
    }

    let membersWithoutSeat : number = 0;
    const members = await getAvailableMemberWithQualifications();
    for (const member of members) {
        if (verifyMemberIsMissonReady(member)) {
            membersWithoutSeat += 1;
        }
    }

    console.log("Längste Wartezeit: ", longestWaitingTimes, "ms");
    console.log("Squadron: ", cyclesTillSquadron, "ms");
    console.log("Full: ", cyclesTillFullVehicle, "ms");
    console.log("Anzahl Member ohne Sitz: ", membersWithoutSeat);

    await saveResultsCsv({
        alarm,
        status,
        unassignedRequiredSeats,
        longestWaitingTimes,
        cyclesTillSquadron: Object.fromEntries(cyclesTillSquadron),
        cyclesTillFullVehicle: Object.fromEntries(cyclesTillFullVehicle),
        membersWithoutSeatOverTime,
        membersWithoutSeat: membersWithoutSeat,
    });
}

type ResultRow = {
    alarm: Alarm;
    status: "finished" | "aborted";
    unassignedRequiredSeats: number;
    longestWaitingTimes: Map<number, number>;
    cyclesTillSquadron: Record<string, number>;
    cyclesTillFullVehicle: Record<string, number>;
    membersWithoutSeatOverTime: number[];
    membersWithoutSeat: number;
};

function escapeCsv(value: unknown): string {
    const text = String(value ?? "");
    return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

async function saveResultsCsv(result: ResultRow): Promise<void> {
    const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
    const resultsDirectory = path.join(process.cwd(), "results");
    const fileName = `${timestamp}-alarm-${result.alarm.alarmcode_id || "unknown"}.csv`;

    const headers = [
        "status",
        "alarmcode_id",
        "alarm_title",
        "alarm_kind",
        "cycles",
        "empty_required_seats",
        "members_without_seat",
        "Cycle",
        "waiting_cycles",
        "members_without_seat_over_cycles",
        "squadron_vehicle_opta",
        "cycles_till_squadron",
        "full_vehicle_opta",
        "cycles_till_full_vehicle",
    ];

    const commonValues = [
        result.status,
        result.alarm.alarmcode_id,
        result.alarm.title,
        result.alarm.kindOfAlarm ?? "",
        result.longestWaitingTimes.size,
        result.unassignedRequiredSeats,
        result.membersWithoutSeat,
    ];

    const waitingTimeEntries = [...result.longestWaitingTimes.entries()].sort(
        ([timeA], [timeB]) => timeA - timeB,
    );
    const squadronEntries = Object.entries(result.cyclesTillSquadron).sort(
        ([optaA], [optaB]) => optaA.localeCompare(optaB),
    );
    const fullVehicleEntries = Object.entries(result.cyclesTillFullVehicle).sort(
        ([optaA], [optaB]) => optaA.localeCompare(optaB),
    );
    const rowCount = Math.max(
        waitingTimeEntries.length,
        result.membersWithoutSeatOverTime.length,
        squadronEntries.length,
        fullVehicleEntries.length,
        1,
    );
    const emptyCommonValues = new Array(commonValues.length).fill("");
    const rows = Array.from({ length: rowCount }, (_, index) => {
        const [measurementTime, waitingTime] = waitingTimeEntries[index] ?? ["", ""];
        const [squadronOpta, squadronTime] = squadronEntries[index] ?? ["", ""];
        const [fullVehicleOpta, fullVehicleTime] = fullVehicleEntries[index] ?? ["", ""];
        return [
            ...(index === 0 ? commonValues : emptyCommonValues),
            measurementTime,
            waitingTime,
            result.membersWithoutSeatOverTime[index] ?? "",
            squadronOpta,
            squadronTime,
            fullVehicleOpta,
            fullVehicleTime,
        ];
    });

    await mkdir(resultsDirectory, { recursive: true });
    await writeFile(
        path.join(resultsDirectory, fileName),
        [
            headers.map(escapeCsv).join(","),
            ...rows.map((row) => row.map(escapeCsv).join(",")),
        ].join("\r\n") + "\r\n",
        "utf-8",
    );

    console.log("Ergebnisse gespeichert:", path.join(resultsDirectory, fileName));
}