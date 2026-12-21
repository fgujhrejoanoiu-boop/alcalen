import { useBookings } from "@calcom/atoms";
import dayjs from "@calcom/dayjs";
// eslint-disable-next-line @calcom/eslint/deprecated-imports-next-router
import { useRouter } from "next/router";
import { Navbar } from "@/components/Navbar";
import { inter } from "@/lib/fonts";

export default function Bookings(props: { calUsername: string; calEmail: string }) {
  const { isLoading: isLoadingUpcomingBookings, data: upcomingBookings } = useBookings({
    take: 50,
    skip: 0,
    status: ["upcoming"],
  });

  const { isLoading: isLoadingPastBookings, data: pastBookings } = useBookings({
    take: 50,
    skip: 0,
    status: ["past"],
  });
  const isLoading = isLoadingUpcomingBookings || isLoadingPastBookings;
  const router = useRouter();

  return (
    <main
      className={`flex min-h-screen flex-col ${inter.className} main flex min-h-full w-full flex-col items-center overflow-visible text-default`}>
      <Navbar username={props.calUsername} />
      <h1 className="my-4 font-semibold text-2xl">{props.calUsername} Bookings</h1>
      {isLoading && <p>Loading...</p>}
      {!isLoading &&
        pastBookings &&
        upcomingBookings &&
        (Boolean(upcomingBookings?.length) || Boolean(pastBookings?.length)) &&
        [...pastBookings, ...upcomingBookings].map((booking) => {
          const date = dayjs(booking.start).toDate();
          const startTime = dayjs(booking?.start).format("h:mma");
          const endTime = dayjs(booking?.end).format("h:mma");
          const day = dayjs(date).format("dddd");
          const month = dayjs(date).format("MMMM");

          return (
            <div
              key={booking.id}
              className="mx-10 my-2 flex w-[80vw] cursor-pointer items-center justify-between overflow-hidden rounded border-[0.8px] border-black py-4"
              onClick={() => {
                router.push(`/${booking.uid}`);
              }}>
              <div>
                <div className="px-6">{`${day}, ${dayjs(booking.start).date()} ${month}`}</div>
                <div className="px-6">
                  <p>
                    {startTime} - {endTime}
                  </p>{" "}
                  <p />
                </div>
              </div>
              <div>
                <div className="px-6">
                  <div className="mb-0.5 font-semibold text-md">
                    <p>{booking.title}</p>
                  </div>
                </div>
                <div className="px-6">
                  <p>
                    {booking?.hosts?.[0]?.name} and {booking.attendees[0].name}
                  </p>{" "}
                  <p />
                </div>
              </div>
            </div>
          );
        })}
    </main>
  );
}
