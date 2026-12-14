# MealBridge – Food Donation and Allocation Platform

MealBridge is a full-stack application I built to connect food donors with NGOs that need food. Donors can list surplus food, NGOs can submit food requirements, and the platform helps match compatible donations with those requests.

I wanted this project to be more than a basic CRUD application, so I included a greedy allocation algorithm that considers food expiry times and NGO request deadlines. I also implemented an FCFS allocator as a baseline for comparing the two approaches.

## What the application does

### Donor
- Create an account and sign in as a donor.
- Add donations with food name, quantity, unit, expiry time, and pickup location.
- View donation records and available quantities.
- Update or remove eligible donations.

### NGO
- Create an account and sign in as an NGO.
- Submit food requests with a quantity, unit, required-by time, and pickup location.
- Browse available donations.
- Run the allocation process for the NGO's active requests.
- View allocation history and request fulfilment status.

### Administrator
- View platform statistics for users, donations, requests, and allocations.
- Monitor registered users, donations, and NGO requests.
- Search and filter records in the management tables.
- Review allocation records and allocated quantities grouped by unit.

## Screenshots

These screenshots show the main pages and workflows in the application.

### Landing page
![MealBridge landing page](screenshots/01-landing-page.png)

### How it works
![How MealBridge works](screenshots/02-how-it-works.png)

### Role selection
![Role selection](screenshots/03-role-selection.png)

### Donor dashboard
![Donor dashboard](screenshots/04-donor-dashboard.png)

![Donor donation records](screenshots/05-donor-donations.png)

### NGO dashboard and allocation
![NGO dashboard](screenshots/06-ngo-dashboard.png)

![Food allocation](screenshots/07-ngo-allocation.png)

![NGO allocation history](screenshots/08-ngo-allocation-history.png)

### Admin dashboard
![Admin dashboard overview](screenshots/09-admin-overview.png)

![Admin allocation monitoring](screenshots/10-admin-allocation-monitoring.png)

## Allocation algorithm

The main allocation algorithm is a deterministic greedy approach. It works with the eligible donations and the active requests of the NGO running the allocation.

1. The backend selects donations that are available, have a positive available quantity, and have not expired.
2. It selects the logged-in NGO's active requests that have a positive remaining quantity and have not passed their required-by time.
3. Donations are sorted by earliest expiry time first.
4. Requests are sorted by earliest required-by time first.
5. The algorithm checks each donation against the requests and matches only when the food name and unit are the same. The comparison ignores case and surrounding whitespace.
6. For a compatible pair, it allocates the smaller of the donation's available quantity and the request's remaining quantity.
7. The backend stores the allocation records and updates the remaining quantities in a database transaction.

For example, if a donation has 50 kg of rice and a request needs 30 kg, the algorithm allocates 30 kg and leaves 20 kg available in that donation.

### Time complexity

Let `D` be the number of eligible donations and `R` the number of active requests.

- Sorting donations: `O(D log D)`
- Sorting requests: `O(R log R)`
- Checking donation-request pairs: `O(D × R)`

The overall time complexity is:

`O(D log D + R log R + D × R)`

### FCFS comparison and benchmarking

I also implemented a First-Come, First-Served (FCFS) allocator as a baseline:

| Greedy allocator | FCFS allocator |
|---|---|
| Processes donations by earliest expiry | Processes donations by creation time |
| Processes requests by earliest required-by time | Processes requests by creation time |

The benchmark script compares both allocators using generated datasets of 100, 250, and 500 donations and requests. It warms up each algorithm, measures execution time over seven runs, and reports average execution time, total allocated quantity, remaining food quantity, and food remaining that expires within the next 24 hours.

The FCFS allocator is used for comparison and benchmarking; the NGO allocation API currently calls the greedy allocator.

## Technology stack

| Part | Technologies |
|---|---|
| Frontend | React 19, JavaScript, Vite |
| Styling | CSS |
| Backend | Python, FastAPI |
| Validation | Pydantic |
| Database | PostgreSQL |
| ORM and driver | SQLAlchemy, Psycopg 3 |
| Authentication | JWT with PyJWT |
| Password hashing | Argon2 with pwdlib |
| Tests | Python `unittest` |

## Project structure

```text
Mealbridge_food_donation_platform/
├── backend/
│   ├── app/
│   │   ├── algorithms/
│   │   │   ├── greedy_allocator.py
│   │   │   └── fcfs_allocator.py
│   │   ├── api/
│   │   │   ├── users.py
│   │   │   ├── donations.py
│   │   │   ├── food_requests.py
│   │   │   ├── allocations.py
│   │   │   └── admin.py
│   │   ├── core/
│   │   ├── db/
│   │   ├── models/
│   │   └── schemas/
│   ├── benchmarks/
│   │   └── benchmark_allocators.py
│   ├── tests/
│   │   ├── test_greedy_allocator.py
│   │   └── test_allocator_comparison.py
│   ├── create_admin.py
│   └── requirements.txt
├── frontend/
│   ├── src/
│   └── package.json
├── screenshots/
└── README.md
```

## Run the project locally

### Prerequisites

- Python
- Node.js and npm
- PostgreSQL
- Git

### 1. Clone the repository

```bash
git clone https://github.com/bhanuteja897834-cmyk/Mealbridge_food_donation_platform.git
cd Mealbridge_food_donation_platform
```

### 2. Create the PostgreSQL database

Create a database named `mealbridge` in PostgreSQL:

```sql
CREATE DATABASE mealbridge;
```

### 3. Configure the backend

Create a file named `.env` inside the `backend` directory:

```env
DB_USER=postgres
DB_PASSWORD=your_postgres_password
DB_HOST=localhost
DB_PORT=5432
DB_NAME=mealbridge

JWT_SECRET_KEY=replace_with_a_long_random_secret
JWT_ALGORITHM=HS256
ACCESS_TOKEN_EXPIRE_MINUTES=30
```

Use your own PostgreSQL credentials and a strong, private JWT secret. Do not commit this file or share its values.

### 4. Install backend dependencies and create tables

From the repository root, run these commands in PowerShell:

```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
python -m app.db.create_tables
```

### 5. Create an administrator account

Run this from the `backend` directory:

```powershell
python create_admin.py
```

Follow the prompts to create the administrator account. Donor and NGO accounts can be registered through the application.

### 6. Start the backend

Still in the `backend` directory:

```powershell
uvicorn app.main:app --reload
```

The backend runs at `http://127.0.0.1:8000`.

- Swagger API documentation: `http://127.0.0.1:8000/docs`
- Health check: `http://127.0.0.1:8000/health`
- Database health check: `http://127.0.0.1:8000/db-health`

### 7. Configure and start the frontend

Open a second terminal and run:

```powershell
cd frontend
```

Create a `.env` file inside the `frontend` directory:

```env
VITE_API_URL=http://127.0.0.1:8000
```

Then install dependencies and start the development server:

```bash
npm install
npm run dev
```

Open `http://localhost:5173` in your browser. Keep both the backend and frontend terminals running while using the application.

## Main API routes

| Module | Route | Purpose |
|---|---|---|
| Users | `POST /users/register` | Register a donor or NGO account |
| Users | `POST /users/login` | Sign in and receive a JWT |
| Users | `GET /users/me` | Get the logged-in user's profile |
| Donations | `/donations/` | Create and browse donations |
| Donations | `/donations/{donation_id}` | Retrieve, update, or remove a donation |
| Food requests | `/food-requests/` | Create and browse active requests |
| Allocations | `POST /allocations/run` | Run the greedy allocator for the logged-in NGO |
| Allocations | `GET /allocations/history` | View the logged-in NGO's allocation history |
| Admin | `GET /admin/dashboard` | Get platform statistics |
| Admin | `GET /admin/users` | View registered users |
| Admin | `GET /admin/donations` | View donation records |
| Admin | `GET /admin/requests` | View food requests |
| Admin | `GET /admin/allocations` | View allocation records |

Protected endpoints use a JWT bearer token. Admin routes require an administrator account. The Swagger page at `/docs` lists the request and response schemas.

## Tests and benchmarks

Run the backend unit tests from the `backend` directory with its virtual environment activated:

```bash
python -m unittest discover -s tests -v
```

Run the allocator benchmark:

```bash
python -m benchmarks.benchmark_allocators
```

Build and lint the frontend from the `frontend` directory:

```bash
npm run lint
npm run build
```

## Notes

The donor, NGO, and admin workflows have been implemented and tested locally. The current setup is intended for local development; production deployment and production-environment testing are separate tasks.

## Developer

**Bhanu Teja Chilukuri**  
[GitHub](https://github.com/bhanuteja897834-cmyk)
