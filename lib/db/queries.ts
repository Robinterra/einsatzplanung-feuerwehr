"use server";
import { prisma } from "@/lib/db/prisma";
import { verifyMemberIsMissonReady } from "@/lib/algorithms/rules";

const TODAY = new Date(1772319600 * 1000); //1772319600

export type MemberWithQualifications = Awaited<
  ReturnType<typeof getAvailableMemberWithQualifications>
>[number];
export type vehicleWithSeats = Awaited<
  ReturnType<typeof getVehiclesWithSeats>
>[number];
export type seat = vehicleWithSeats["seats"][number];

export async function getAvailableMemberWithQualifications() {
  const members = await prisma.member_presence_view.findMany({
    where: {
      present: 1,
      seat_id: null,
    },
    select: {
      id: true,
      first_name: true,
      last_name: true,
      presence_timestamp: true,
      members: {
        select: {
          member_trainings_view: {
            select: {
              training_id: true,
              training: {
                select: {
                  ref: true,
                },
              },
            },
            where: {
              training: {
                ref: {
                  not: null,
                },
              },
              status: "passed",
              OR: [
                {
                  expiration: null,
                },
                {
                  expiration: {
                    gte: TODAY,
                  },
                },
              ],
            },
          },
          vehicle_instructions_view: {
            select: {
              vehicle_id: true,
              vehicles: {
                select: {
                  opta: true,
                },
              },
            },
            where: {
              OR: [
                {
                  suspended_until: null,
                },
                {
                  suspended_until: {
                    lt: TODAY,
                  },
                },
              ],
            },
          },
        },
      },
    },
  });
  return members;
}

export async function assignMembersToSeats(
  SeatAssignments: Record<string, string | null>,
  Vehicles: string[] | null,
) {
  const entries = Object.entries(SeatAssignments).filter(
    ([, memberId]) => !!memberId,
  );

  if (entries.length === 0 || !Vehicles?.length) {
    return [];
  }

  const updates = [];
  const assignedMembers = new Set<string>();

  // Process writes one at a time: concurrent updates to presence-log rows can
  // cause MariaDB's adapter to report that a record changed since it was read.
  for (const [seatId, memberId] of entries) {
    if (!memberId || assignedMembers.has(memberId)) continue;

    const latestPresence = await prisma.member_presence_logs.findFirst({
      where: {
        member_id: memberId,
      },
      orderBy: {
        timestamp: "desc",
      },
    });

    if (!latestPresence) continue;

    const vehicleReady = await prisma.vehicle_seats.findFirst({
      where: {
        id: seatId,
        vehicle_id: { in: Vehicles },
      },
    });

    if (!vehicleReady) continue;

    // updateMany issues a single atomic UPDATE instead of Prisma's read-then-
    // update operation, avoiding stale-record conflicts under concurrent calls.
    const result = await prisma.member_presence_logs.updateMany({
      where: {
        id: latestPresence.id,
      },
      data: {
        seat_id: seatId,
      },
    });

    if (result.count > 0) {
      assignedMembers.add(memberId);
      updates.push(result);
    }
  }

  return updates;
}

export async function confirmVehicleInstruction(
  MemberId: string,
  vehicleOpta: string,
) {
  const vehicle = await prisma.vehicles.findFirst({
    select: {
      id: true,
    },
    where: {
      opta: vehicleOpta,
    },
  });

  const instructions = await prisma.vehicle_instruction_logs.findFirst({
    select: {
      instructed: true,
    },
    where: {
      member_id: MemberId,
      vehicle_id: vehicle.id,
    },
    orderBy: { created_at: "desc" },
  });

  return instructions ?? null;
}

export async function getVehiclesWithSeats(vehicleID: string[]) {
  const vehicles = await prisma.vehicles.findMany({
    where: {
      id: {
        in: vehicleID,
      },
    },
    select: {
      id: true,
      opta: true,
      vehicle_seats: {
        select: {
          id: true,
          seat: true,
          agt: true,
          leadership: true,
        },
        orderBy: {
          seat: "asc",
        },
      },
    },
    orderBy: {
      opta: "asc",
    },
  });

  return vehicles
    .filter((vehicle) => !!vehicle.opta)
    .map((vehicle) => ({
      id: vehicle.id,
      opta: vehicle.opta!,
      seats: vehicle.vehicle_seats,
    }));
}
export async function getAssignedSeatIds() {
  const assigendSeats = await prisma.member_presence_view.findMany({
    select: { seat_id: true,
              id: true
     },
    where: {
      seat_id: { not: null },
    },
  });
  return assigendSeats;
}

export async function getPresentMemberAssignments(vehicleID: string[]) {
  const vehicles = await prisma.vehicles.findMany({
    where: {
      id: {
        in: vehicleID,
      },
    },
    select: {
      opta: true,
      vehicle_seats: {
        select: {
          id: true,
          seat: true,
        },
      },
    },
  });

  const seatIds = vehicles.flatMap((vehicle) =>
    vehicle.vehicle_seats
      .map((seat) => seat.id)
      .filter((seatId): seatId is string => seatId !== null),
  );

  const presentMembers = await prisma.member_presence_view.findMany({
    where: {
      present: 1,
      seat_id: {
        in: seatIds,
      },
    },
    select: {
      seat_id: true,
      id: true,
    },
    orderBy: {
      presence_timestamp: "desc",
    },
  });

  const memberBySeat = new Map<string, string>();
  for (const member of presentMembers) {
    if (member.seat_id && !memberBySeat.has(member.seat_id)) {
      memberBySeat.set(member.seat_id, `${member.id}`);
    }
  }

  return vehicles.reduce<Record<string, Record<string, string | null>>>(
    (assignments, vehicle) => {
      if (!vehicle.opta) {
        return assignments;
      }

      assignments[vehicle.opta] = Object.fromEntries(
        vehicle.vehicle_seats.map((seat) => [
          seat.seat,
          seat.id ? (memberBySeat.get(seat.id) ?? null) : null,
        ]),
      );

      return assignments;
    },
    {},
  );
}

export async function getVehicles() {
  const vehicles = await prisma.vehicles.findMany({
    select: {
      id: true,
      opta: true,
    },
    where: { license_plate: { not: null } },
  });

  return vehicles;
}

export async function getIDsOfVehicles(vehicleOpta: string[]) {
  const vehicles = await prisma.vehicles.findMany({
    where: {
      opta: {
        in: vehicleOpta,
      },
    },
    select: {
      id: true,
    },
  });

  return vehicles.map((vehicle) => vehicle.id);
}

export async function getOpta(vehicleIds: string[]) {
  const vehicles = await prisma.vehicles.findMany({
    select: {
      id: true,
      opta: true,
    },
    where: {
      id: { in: vehicleIds },
    },
  });

  return vehicles;
}

export async function getMemberInformation(memberId: string) {
  const member = await prisma.members.findUnique({
    select: {
      first_name: true,
      last_name: true,
      member_trainings_view: {
        select: {
          training: {
            select: {
              ref: true,
            },
          },
        },
        where: {
          training: { ref: { not: null } },
          status: "passed",
          OR: [
            {
              expiration: null,
            },
            {
              expiration: {
                gte: TODAY,
              },
            },
          ],
        },
      },
    },
    where: {
      id: memberId,
    },
  });
  if (!member) {
    return null;
  }

  return {
    name: `${member.last_name}, ${member.first_name}`,
    trainings: member.member_trainings_view
      .map((memberTraining) => memberTraining.training.ref)
      .join(", "),
  };
}

export async function getAssignedVehicles() {
  const presentMemberSeats = await prisma.member_presence_view.findMany({
    where: {
      present: 1,
      seat_id: { not: null },
    },
    select: {
      seat_id: true,
    },
    orderBy: {
      presence_timestamp: "desc",
    },
  });

  const vehicles = await prisma.vehicles.findMany({
    where: {
      license_plate: {
        not: null,
      },
      vehicle_seats: {
        none: {
          id: {
            notIn: presentMemberSeats.map((s) => s.seat_id),
          },
        },
      },
    },
    select: {
      id: true,
    },
  });

  return vehicles;
  //alle vehicle, für die alle sitze mit anwesenden membern beetzt sind
}

export async function getTrainigs(memberId: string) {
  const trainings = await prisma.member_trainings_view.findMany({
    where: {
      training: { ref: { not: null } },
      member_id: memberId,
      status: "passed",
      OR: [
        {
          expiration: null,
        },
        {
          expiration: {
            gte: TODAY,
          },
        },
      ],
    },
    select: {
      training: {
        select: {
          ref: true,
        },
      },
    },
  });
  return trainings.map((memberTraining) => memberTraining.training.ref);
}

export async function getDBIdsOfMembers(memberIds: string[]) {
  const members = await prisma.members.findMany({
    where: {
      personnel_nr: {
        in: memberIds.map((id) => Number(id)),
      },
    },
    select: {
      id: true,
    },
  });

  return members.map((member) => member.id);
}

export async function getTimeTillSquadron(vehicle: vehicleWithSeats, startingTime: number) {
  let lastPlacedMember : number = 0;
  const presentMembersSeats = await getPresentMemberSeats();
  for (const seat of vehicle.seats) {
    if (seat.seat !== "ME" && seat.seat !== "STF" && seat.seat !== "STM") {
      const member = presentMembersSeats.find((member) => member.seat_id === seat.id);
      if (member?.presence_timestamp) {
        lastPlacedMember = Math.max(lastPlacedMember, Number(member.presence_timestamp));
      } else {
        lastPlacedMember = 0;
        break;
      }
    }
  }
  return Math.max(lastPlacedMember - startingTime, 0);
}

export async function getTimeTillFullVehicle(vehicle: vehicleWithSeats, startingTime: number) {
  let lastPlacedMember : number = 0;
  const presentMembersSeats = await getPresentMemberSeats();
  for (const seat of vehicle.seats) {
    const member = presentMembersSeats.find((member) => member.seat_id === seat.id);
    if (member?.presence_timestamp) {
      lastPlacedMember = Math.max(lastPlacedMember, Number(member.presence_timestamp));
    }
  }
  return Math.max(lastPlacedMember - startingTime, 0);
}

export async function longestMemberWaitingTime(startingTime : number) {
  let memberWithoutSeat = await getAvailableMemberWithQualifications();
  memberWithoutSeat = memberWithoutSeat.filter((member) => verifyMemberIsMissonReady(member));
  const memberTimesOfArrival = await prisma.member_presence_view.findMany({
    where: {
      present: 1,
      seat_id: null,
      id: {
        in: memberWithoutSeat.map((member) => member.id),
      },
    },
    select: {
      presence_timestamp: true,
    },
  });
  const currentTime = Date.now();
  const waitingTimes = memberTimesOfArrival.map(
    (member) => currentTime - member.presence_timestamp.getTime(),
  );

  return [currentTime - startingTime, Math.max(...waitingTimes, 0)];
}

export async function getPresentMemberSeats() {
  return await prisma.member_presence_view.findMany({
    where: {
      present: 1,
      seat_id: { not: null },
    },
    select: {
      seat_id: true,
      presence_timestamp: true,
    },
    orderBy: {
      presence_timestamp: "desc",
    },
  })
}

export async function countEmpytRequiredSeats(vehicle: vehicleWithSeats) {
  const memberSeats = await getPresentMemberSeats();
  let counter : number = 0;
  for (const seat of vehicle.seats) {
    if (seat.seat === "GF" || seat.seat === "MA") {
      if (!memberSeats.find((member) => member.seat_id === seat.id)){
        counter += 1;
      }
    }
  }
  return counter;
}

/* Alle Menschen die Anwesend sind, davon die Personalnummer, Qualifikation (AGT, Fahrzeuge, TH, Führungslehrgang) */
